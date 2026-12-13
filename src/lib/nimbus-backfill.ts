import { env } from 'cloudflare:workers';
import { resolveNimbusCreds } from './nimbus';
import {
	nimbusListLastPage,
	nimbusListRows,
	nimbusShipmentCandidate,
	preferNimbusCandidate,
	type NimbusShipmentCandidate,
} from './nimbus-backfill-logic';
import { shouldApplyNimbusStatus, type NimbusFulfillmentStatus } from './nimbus-webhook';

const NIMBUS_BASE = 'https://ship.nimbuspost.com/api';
export const NIMBUS_BACKFILL_MIN_INTERVAL_MS = 500; // 2 req/s; supplied docs allow 10 req/s.
const NIMBUS_BACKFILL_MAX_PAGES = 50;

type LocalOrder = {
	id: number;
	order_number: string;
	fulfillment_status: NimbusFulfillmentStatus;
	nimbus_awb: string | null;
	nimbus_id: string | null;
	nimbus_event_at: string | null;
	created_at: string;
};

type PageFetch = { payload: unknown; requests: number };

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

class NimbusBackfillClient {
	private lastRequestAt = 0;
	requests = 0;

	constructor(private apiKey: string) {}

	private async once(url: string): Promise<Response> {
		const remaining = NIMBUS_BACKFILL_MIN_INTERVAL_MS - (Date.now() - this.lastRequestAt);
		if (remaining > 0) await wait(remaining);
		this.lastRequestAt = Date.now();
		this.requests++;
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 8_000);
		try {
			return await fetch(url, { headers: { 'NP-API-KEY': this.apiKey }, signal: controller.signal });
		} finally {
			clearTimeout(timeout);
		}
	}

	async json(url: string, allowNotFound = false): Promise<PageFetch | null> {
		let response = await this.once(url);
		if (response.status === 429) {
			const seconds = Math.min(10, Math.max(1, Number(response.headers.get('retry-after') || '2') || 2));
			await wait(seconds * 1_000);
			response = await this.once(url); // one controlled retry; never a retry storm
		}
		const payload = await response.json().catch(() => null);
		if (allowNotFound && response.status === 404) return null;
		if (!response.ok) throw new Error(`Nimbus list API returned HTTP ${response.status}. Backfill stopped before writing orders.`);
		return { payload, requests: this.requests };
	}
}

function pageSignature(rows: Record<string, unknown>[]): string {
	if (!rows.length) return 'empty';
	const first = nimbusShipmentCandidate(rows[0]).references;
	const last = nimbusShipmentCandidate(rows[rows.length - 1]).references;
	return `${rows.length}:${first.shipmentId || first.awb || first.id || ''}:${last.shipmentId || last.awb || last.id || ''}`;
}

type NimbusListStrategy = {
	name: string;
	url: (page: number) => URL;
};

function nimbusOrderListStrategies(from: string, to: string): NimbusListStrategy[] {
	const make = (name: string, params: (url: URL, page: number) => void): NimbusListStrategy => ({
		name,
		url(page) {
			const url = new URL(`${NIMBUS_BASE}/orders`);
			params(url, page);
			return url;
		},
	});
	return [
		// This account accepts the documented page-size option but returns 404 for
		// the documented sort/date combinations, so prefer the proven form.
		make('page-size-100', (url, page) => {
			url.searchParams.set('page', String(page));
			url.searchParams.set('per_page', '100');
		}),
		make('dated-newest-100', (url, page) => {
			url.searchParams.set('page', String(page));
			url.searchParams.set('per_page', '100');
			url.searchParams.set('sort', 'DESC');
			url.searchParams.set('sort_by', 'id');
			url.searchParams.set('from', from);
			url.searchParams.set('to', to);
		}),
		make('reversed-dates-newest-100', (url, page) => {
			url.searchParams.set('page', String(page));
			url.searchParams.set('per_page', '100');
			url.searchParams.set('sort', 'DESC');
			url.searchParams.set('sort_by', 'id');
			url.searchParams.set('from', to);
			url.searchParams.set('to', from);
		}),
		make('newest-by-id', (url, page) => {
			url.searchParams.set('page', String(page));
			url.searchParams.set('sort', 'DESC');
			url.searchParams.set('sort_by', 'id');
		}),
		make('newest-default-key', (url, page) => {
			url.searchParams.set('page', String(page));
			url.searchParams.set('sort', 'DESC');
		}),
		make('bare-page', (url, page) => {
			if (page > 1) url.searchParams.set('page', String(page));
		}),
	];
}

async function fetchOrderPages(client: NimbusBackfillClient, from: string, to: string, localOrderNumbers: Set<string>) {
	const rows: Record<string, unknown>[] = [];
	const signatures = new Set<string>();
	let pages = 0;
	let observedKeys: string[] = [];
	let selected: { strategy: NimbusListStrategy; first: PageFetch } | null = null;
	for (const strategy of nimbusOrderListStrategies(from, to)) {
		const first = await client.json(strategy.url(1).toString(), true);
		if (first) {
			selected = { strategy, first };
			break;
		}
	}
	if (!selected) throw new Error('Nimbus rejected every documented order-list form. Backfill stopped before writing orders.');
	const matched = new Set<string>();
	for (let page = 1; page <= NIMBUS_BACKFILL_MAX_PAGES; page++) {
		const fetched = page === 1 ? selected.first : await client.json(selected.strategy.url(page).toString());
		if (!fetched) throw new Error('Nimbus list pagination unexpectedly returned 404. Backfill stopped before writing orders.');
		const { payload } = fetched;
		const pageRows = nimbusListRows(payload);
		pages = page;
		if (page === 1 && pageRows[0]) observedKeys = Object.keys(pageRows[0]).sort().slice(0, 40);
		if (!pageRows.length) break;
		const signature = pageSignature(pageRows);
		if (signatures.has(signature)) throw new Error('Nimbus pagination repeated a page. Backfill stopped before writing orders.');
		signatures.add(signature);
		rows.push(...pageRows);
		let oldestOnPage = '';
		for (const row of pageRows) {
			const candidate = nimbusShipmentCandidate(row);
			const orderNumber = candidate.references.orderNumber;
			if (orderNumber && localOrderNumbers.has(orderNumber)) matched.add(orderNumber);
			const orderDate = typeof row.order_date === 'string' ? row.order_date : '';
			if (orderDate && (!oldestOnPage || orderDate < oldestOnPage)) oldestOnPage = orderDate;
		}
		if (matched.size === localOrderNumbers.size) break;
		// Rows are newest-first: once a whole page predates the oldest local
		// order, deeper pages cannot contain anything matchable. An order number
		// that never appears (deleted in Nimbus, renamed channel order) must not
		// keep the scan running to the cap — and hitting the cap is a partial
		// result, not a failure: everything scanned so far is still applied.
		if (oldestOnPage && oldestOnPage < from) break;
		const lastPage = nimbusListLastPage(payload);
		if (lastPage != null && page >= lastPage) break;
	}
	return { rows, pages, observedKeys, strategy: selected.strategy.name, pageCapReached: pages >= NIMBUS_BACKFILL_MAX_PAGES };
}

function statusCounts(candidates: Map<string, NimbusShipmentCandidate>): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const candidate of candidates.values()) {
		const key = candidate.status || 'unrecognized';
		counts[key] = (counts[key] || 0) + 1;
	}
	return counts;
}

// GET /orders only reports booking-level states (new/booked/cancelled). The
// shipment journey — picked, in transit, delivered, RTO — lives on
// GET /shipments rows (order_id, status, awb_number, event_time). Scan the
// shipment pages newest-first and keep the newest non-cancelled shipment per
// Nimbus order id; cancelled shipment rows are replaced bookings and must
// never override the live journey.
async function fetchShipmentTruth(
	client: NimbusBackfillClient,
	wantedOrderIds: Set<string>,
	oldestOrderDate: string,
): Promise<{ byOrderId: Map<string, NimbusShipmentCandidate>; pages: number }> {
	const byOrderId = new Map<string, NimbusShipmentCandidate>();
	const matched = new Set<string>();
	let pages = 0;
	for (let page = 1; page <= NIMBUS_BACKFILL_MAX_PAGES; page++) {
		const fetched = await client.json(`${NIMBUS_BASE}/shipments?page=${page}&per_page=100&sort=desc&sort_by=id`, page === 1);
		if (!fetched) break;
		const rows = nimbusListRows(fetched.payload);
		if (!rows.length) break;
		pages++;
		let oldestOnPage = '';
		for (const row of rows) {
			const candidate = nimbusShipmentCandidate(row);
			const created = typeof row.created === 'string' ? row.created : '';
			if (created && (!oldestOnPage || created < oldestOnPage)) oldestOnPage = created;
			const orderId = candidate.references.orderId;
			if (!orderId || !candidate.status || candidate.status === 'cancelled') continue;
			if (!byOrderId.has(orderId)) byOrderId.set(orderId, candidate);
			if (wantedOrderIds.has(orderId)) matched.add(orderId);
		}
		if (matched.size >= wantedOrderIds.size && wantedOrderIds.size > 0) break;
		// Rows are newest-first; once a whole page predates the oldest local
		// order there is nothing further back worth scanning.
		if (oldestOnPage && oldestOnPage < oldestOrderDate) break;
		const lastPage = nimbusListLastPage(fetched.payload);
		if (lastPage != null && page >= lastPage) break;
	}
	return { byOrderId, pages };
}

export async function runNimbusHistoricalBackfill(dryRun: boolean, accountId?: string) {
	const credentials = await resolveNimbusCreds(accountId);
	if (!credentials.apiKey) throw new Error('Nimbus API key is not configured.');
	const accountWhere = accountId ? ` AND nimbus_account_id=?` : ` AND nimbus_account_id IS NULL`;
	const statement = env.DB.prepare(
		`SELECT id,order_number,fulfillment_status,nimbus_awb,nimbus_id,nimbus_event_at,created_at
		 FROM orders WHERE nimbus_status='pushed'${accountWhere} ORDER BY id ASC`
	);
	const orders = (await (accountId ? statement.bind(accountId) : statement).all<LocalOrder>()).results || [];
	if (!orders.length) return { ok: true, dryRun, historicalOrders: 0, updated: 0, message: 'No pushed historical orders found.' };

	const from = orders[0].created_at.slice(0, 10);
	const to = new Date().toISOString().slice(0, 10);
	const client = new NimbusBackfillClient(credentials.apiKey);
	const localByNumber = new Map(orders.map((order) => [order.order_number, order]));
	const { rows, pages, observedKeys, strategy, pageCapReached } = await fetchOrderPages(client, from, to, new Set(localByNumber.keys()));
	const candidates = new Map<string, NimbusShipmentCandidate>();
	let rowsWithOrderNumber = 0;
	let rowsWithRecognizedStatus = 0;
	for (const row of rows) {
		const candidate = nimbusShipmentCandidate(row);
		// On GET /orders the documented row-level `id` is the Nimbus order ID.
		if (!candidate.references.orderId && candidate.references.id) candidate.references.orderId = candidate.references.id;
		const orderNumber = candidate.references.orderNumber;
		if (orderNumber) rowsWithOrderNumber++;
		if (candidate.status) rowsWithRecognizedStatus++;
		if (!orderNumber || !localByNumber.has(orderNumber)) continue;
		const current = candidates.get(orderNumber);
		candidates.set(orderNumber, current ? preferNimbusCandidate(current, candidate) : candidate);
	}

	// Overlay the shipment journey (picked / in transit / delivered / RTO) on
	// top of the booking-level candidates. Shipment rows are matched by the
	// live booking's Nimbus order id — for rebooked orders that is the
	// replacement id the candidate already carries.
	const wantedOrderIds = new Set<string>();
	for (const candidate of candidates.values()) {
		const orderId = candidate.references.orderId || candidate.references.id;
		if (orderId) wantedOrderIds.add(orderId);
	}
	for (const order of orders) if (order.nimbus_id) wantedOrderIds.add(order.nimbus_id);
	const shipments = await fetchShipmentTruth(client, wantedOrderIds, from);
	let shipmentOverlays = 0;
	for (const candidate of candidates.values()) {
		const orderId = candidate.references.orderId || candidate.references.id;
		const truth = orderId ? shipments.byOrderId.get(orderId) : undefined;
		if (!truth || !truth.status) continue;
		candidate.status = truth.status;
		if (truth.references.awb) candidate.references.awb = truth.references.awb;
		if (truth.references.shipmentId) candidate.references.shipmentId = truth.references.shipmentId;
		if (truth.eventTime) candidate.eventTime = truth.eventTime;
		shipmentOverlays++;
	}
	// Orders the order-list scan missed can still be matched by their stored
	// Nimbus order id against the shipment pages.
	for (const order of orders) {
		if (candidates.has(order.order_number) || !order.nimbus_id) continue;
		const truth = shipments.byOrderId.get(order.nimbus_id);
		if (!truth || !truth.status) continue;
		candidates.set(order.order_number, {
			...truth,
			references: { ...truth.references, orderNumber: order.order_number, orderId: truth.references.orderId || order.nimbus_id },
		});
		shipmentOverlays++;
	}

	let wouldUpdate = 0;
	let statusUpdates = 0;
	let awbLinks = 0;
	let idLinks = 0;
	let rebooks = 0;
	let alreadyCurrent = 0;
	const statements: D1PreparedStatement[] = [];
	for (const [orderNumber, candidate] of candidates) {
		const order = localByNumber.get(orderNumber)!;
		// Rebooked shipments: address edits cancel + recreate the Nimbus order
		// under the same order number, and preferNimbusCandidate picks the live
		// replacement over its cancelled sibling. GET /orders rows carry no AWB,
		// so a different Nimbus order id (recreation always mints a new one) is
		// the replacement signal; a different AWB (other strategies) also counts.
		const nimbusOrderId = candidate.references.orderId || null;
		const liveCandidate = !!candidate.status && candidate.status !== 'cancelled';
		const newShipment =
			(!!order.nimbus_awb && !!candidate.references.awb && candidate.references.awb !== order.nimbus_awb) ||
			(!!order.nimbus_id && !!nimbusOrderId && nimbusOrderId !== order.nimbus_id);
		const isRebook = liveCandidate && newShipment;
		// A cancelled row whose preferred candidate is live must adopt the live
		// truth even when identifiers match — the stored cancel belongs to a
		// replaced booking (or was simply wrong).
		const escapeCancel = liveCandidate && order.fulfillment_status === 'cancelled';
		const statusChanged = isRebook || escapeCancel
			? !!candidate.status && candidate.status !== order.fulfillment_status
			: !!candidate.status && shouldApplyNimbusStatus(order.fulfillment_status, candidate.status, order.nimbus_event_at, candidate.eventTime);
		const awbChanged = (!order.nimbus_awb || isRebook) && !!candidate.references.awb && candidate.references.awb !== order.nimbus_awb;
		const idChanged = (!order.nimbus_id || isRebook) && !!nimbusOrderId && nimbusOrderId !== order.nimbus_id;
		if (!statusChanged && !awbChanged && !idChanged) {
			alreadyCurrent++;
			continue;
		}
		wouldUpdate++;
		if (statusChanged) statusUpdates++;
		if (awbChanged) awbLinks++;
		if (idChanged) idLinks++;
		if (isRebook) rebooks++;
		if (dryRun) continue;

		const assignments: string[] = [];
		const bindings: unknown[] = [];
		if (isRebook) assignments.push(`rebook_count=rebook_count+1`);
		if (statusChanged) {
			assignments.push(`fulfillment_status=?`, `fulfillment_updated_at=datetime('now')`);
			bindings.push(candidate.status);
		}
		if (candidate.eventTime) {
			assignments.push(`nimbus_event_at=?`);
			bindings.push(candidate.eventTime);
		}
		if (awbChanged) {
			assignments.push(`nimbus_awb=?`);
			bindings.push(candidate.references.awb);
		}
		if (idChanged) {
			assignments.push(`nimbus_id=?`);
			bindings.push(nimbusOrderId);
		}
		bindings.push(order.id);
		statements.push(env.DB.prepare(`UPDATE orders SET ${assignments.join(', ')} WHERE id=?`).bind(...bindings));
	}

	let updated = 0;
	if (!dryRun) {
		for (let index = 0; index < statements.length; index += 50) {
			const results = await env.DB.batch(statements.slice(index, index + 50));
			for (const result of results) updated += result.meta?.changes || 0;
		}
	}

	return {
		ok: true,
		dryRun,
		rateLimit: { documentedRequestsPerSecond: 10, usedRequestsPerSecond: 2, concurrentRuns: 1 },
		dateRange: { from, to },
		listStrategy: strategy,
		apiRequests: client.requests,
		pages,
		pageCapReached,
		shipmentPages: shipments.pages,
		shipmentOverlays,
		shipmentsScanned: rows.length,
		rowsWithOrderNumber,
		rowsWithRecognizedStatus,
		historicalOrders: orders.length,
		matchedOrders: candidates.size,
		unmatchedOrders: orders.length - candidates.size,
		statusCounts: statusCounts(candidates),
		wouldUpdate,
		updated: dryRun ? 0 : updated,
		statusUpdates,
		awbLinks,
		idLinks,
		rebooks,
		alreadyCurrent,
		observedKeys,
	};
}

export async function acquireNimbusBackfillLock(): Promise<string | null> {
	const token = `${new Date(Date.now() + 5 * 60_000).toISOString()}|${crypto.randomUUID()}`;
	const row = await env.DB.prepare(
		`INSERT INTO settings(key,value,updated_at) VALUES('nimbus_backfill_lock',?,datetime('now'))
		 ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
		 WHERE substr(settings.value,1,24)<strftime('%Y-%m-%dT%H:%M:%fZ','now')
		 RETURNING value`,
	).bind(token).first<{ value: string }>();
	return row?.value === token ? token : null;
}

export async function releaseNimbusBackfillLock(token: string): Promise<void> {
	await env.DB.prepare(`DELETE FROM settings WHERE key='nimbus_backfill_lock' AND value=?`).bind(token).run();
}
