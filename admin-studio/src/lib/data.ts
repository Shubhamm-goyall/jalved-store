import { sourceDb } from './source';
import { matchesWordQuery } from './search';
import { IST_OFFSET, parseDateRange, rangeCondition, type DateRange, type DateRangeInput } from './date-range';
import { capturedRecoverySql, consolidateRecoveryLeads, pendingRecoverySql } from './recovery-leads';
import { sqliteOffsetModifier } from './timezones';
import { reliableRead } from './reliable-read';
export { REPORTING_PERIODS, parseDateRange, parseRange, rangeCondition, rangeQuery } from './date-range';
export type { DateRange, DateRangeInput, RangeKey } from './date-range';

export type SnapshotMetadata = { generatedAt: string; stale: boolean; snapshotSource: 'live' | 'memory' | 'edge' | 'stale' };

function rangeCacheKey(range: DateRangeInput): string {
	if (typeof range === 'string') return range;
	return range.key === 'custom' ? `custom:${range.from}:${range.to}` : range.key;
}

export type OverviewMetrics = {
	orders: number;
	sales: number;
	subtotal: number;
	cod: number;
	prepaid: number;
	paid: number;
	delivered: number;
	cancelled: number;
	rto: number;
	nimbusPushed: number;
	nimbusFailed: number;
	customers: number;
	sessions: number;
	abandoned: number;
	abandonedValue: number;
};

export type OrderSummary = {
	id: number;
	order_number: string;
	created_at: string;
	name: string;
	phone: string;
	city: string;
	state: string;
	total: number;
	payment_method: string;
	payment_status: string;
	fulfillment_status: string;
	nimbus_status: string | null;
	primary_slug: string | null;
};

export async function getOverview(range: DateRangeInput) {
	const snapshot = await reliableRead(`overview:${rangeCacheKey(range)}`, async () => {
		const db = sourceDb();
		const where = rangeCondition(range);
		const [metricRows, sessionRows, customerRows, abandonedRows, daily, products, states, recent] = await db.batch<Record<string, unknown>>([
		{ sql: `SELECT COUNT(*) orders, COALESCE(SUM(total),0) sales, COALESCE(SUM(subtotal),0) subtotal,
			SUM(CASE WHEN payment_method='cod' THEN 1 ELSE 0 END) cod,
			SUM(CASE WHEN payment_method='online_requested' THEN 1 ELSE 0 END) prepaid,
			SUM(CASE WHEN payment_status='paid' THEN 1 ELSE 0 END) paid,
			SUM(CASE WHEN fulfillment_status='delivered' THEN 1 ELSE 0 END) delivered,
			SUM(CASE WHEN fulfillment_status='cancelled' THEN 1 ELSE 0 END) cancelled,
			SUM(CASE WHEN fulfillment_status='rto' THEN 1 ELSE 0 END) rto,
			SUM(CASE WHEN nimbus_status='pushed' THEN 1 ELSE 0 END) nimbusPushed,
			SUM(CASE WHEN nimbus_status='failed' THEN 1 ELSE 0 END) nimbusFailed
			FROM orders WHERE ${where}` },
		{ sql: `SELECT COUNT(*) sessions FROM sessions WHERE ${where}` },
		{ sql: `SELECT COUNT(DISTINCT phone) customers FROM orders WHERE ${where}` },
		{ sql: `SELECT COUNT(*) abandoned, COALESCE(SUM(price),0) abandonedValue FROM abandoned_checkouts WHERE recovered=0 AND ${rangeCondition(range)}` },
		{ sql: `SELECT date(created_at,'+330 minutes') day, COUNT(*) orders, COALESCE(SUM(total),0) sales
			FROM orders WHERE ${where} GROUP BY day ORDER BY day` },
		{ sql: `SELECT COALESCE(primary_slug,'unknown') slug, COUNT(*) orders, COALESCE(SUM(total),0) sales,
			SUM(CASE WHEN fulfillment_status='delivered' THEN 1 ELSE 0 END) delivered
			FROM orders WHERE ${where} GROUP BY primary_slug ORDER BY sales DESC LIMIT 8` },
		{ sql: `SELECT COALESCE(NULLIF(state,''),'Unknown') state, COUNT(*) orders, COALESCE(SUM(total),0) sales
			FROM orders WHERE ${where} GROUP BY state ORDER BY orders DESC, sales DESC LIMIT 8` },
		{ sql: `SELECT id,order_number,created_at,name,phone,city,state,total,payment_method,payment_status,
			fulfillment_status,nimbus_status,primary_slug FROM orders WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT 8` },
		]);
		const metrics = {
			orders: 0, sales: 0, subtotal: 0, cod: 0, prepaid: 0, paid: 0, delivered: 0,
			cancelled: 0, rto: 0, nimbusPushed: 0, nimbusFailed: 0, customers: 0,
			sessions: 0, abandoned: 0, abandonedValue: 0,
			...(metricRows[0] || {}), ...(sessionRows[0] || {}), ...(customerRows[0] || {}), ...(abandonedRows[0] || {}),
		} as OverviewMetrics;
		return {
			metrics,
			daily: daily as Array<{ day: string; orders: number; sales: number }>,
			products: products as Array<{ slug: string; orders: number; sales: number; delivered: number }>,
			states: states as Array<{ state: string; orders: number; sales: number }>,
			recent: recent as unknown as OrderSummary[],
		};
	}, { freshMs: 10_000, staleMs: 10 * 60 * 1000 });
	return { ...snapshot.value, generatedAt: snapshot.generatedAt, stale: snapshot.stale, snapshotSource: snapshot.source };
}

export type OrderFilters = {
	page: number;
	query: string;
	payment: string;
	fulfillment: string;
	nimbus: string;
	sort: 'created_at' | 'total' | 'name';
	direction: 'asc' | 'desc';
	range: DateRange;
};

export function parseOrderFilters(params: URLSearchParams): OrderFilters {
	const page = Math.max(1, Math.min(1000, Number.parseInt(params.get('page') || '1', 10) || 1));
	const sort = ['created_at', 'total', 'name'].includes(params.get('sort') || '') ? params.get('sort') as OrderFilters['sort'] : 'created_at';
	const direction = params.get('direction') === 'asc' ? 'asc' : 'desc';
	return {
		page,
		query: (params.get('q') || '').trim().slice(0, 100),
		payment: ['cod', 'online_requested'].includes(params.get('payment') || '') ? params.get('payment')! : '',
		fulfillment: ['pending', 'confirmed', 'in_transit', 'delivered', 'cancelled', 'rto'].includes(params.get('fulfillment') || '') ? params.get('fulfillment')! : '',
		nimbus: ['pushed', 'failed', 'pending'].includes(params.get('nimbus') || '') ? params.get('nimbus')! : '',
		sort,
		direction,
		range: parseDateRange(params),
	};
}

export async function getOrders(filters: OrderFilters) {
	const snapshot = await reliableRead(`orders:${JSON.stringify(filters)}`, async () => {
		const db = sourceDb();
		const clauses = ['1=1'];
		const values: unknown[] = [];
	if (filters.query) {
		clauses.push(`(order_number LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR city LIKE ? ESCAPE '\\' OR primary_slug LIKE ? ESCAPE '\\' OR items_json LIKE ? ESCAPE '\\')`);
		const escaped = filters.query.replace(/[\\%_]/g, '\\$&');
		values.push(...Array(6).fill(`%${escaped}%`));
	}
	if (filters.payment) { clauses.push('payment_method = ?'); values.push(filters.payment); }
	if (filters.fulfillment) { clauses.push('fulfillment_status = ?'); values.push(filters.fulfillment); }
	if (filters.nimbus === 'pending') clauses.push("(nimbus_status IS NULL OR nimbus_status='')");
	else if (filters.nimbus) { clauses.push('nimbus_status = ?'); values.push(filters.nimbus); }
	clauses.push(rangeCondition(filters.range));
	const where = clauses.join(' AND ');
	const pageSize = 25;
	const offset = (filters.page - 1) * pageSize;
	const [countRows, rows] = await db.batch<Record<string, unknown>>([
		{ sql: `SELECT COUNT(*) total FROM orders WHERE ${where}`, values },
		{ sql: `SELECT id,order_number,created_at,name,phone,address,landmark,city,state,pincode,total,payment_method,payment_status,
			fulfillment_status,fulfillment_updated_at,nimbus_status,nimbus_id,nimbus_error,primary_slug,items_json
			FROM orders WHERE ${where} ORDER BY ${filters.sort} ${filters.direction.toUpperCase()}, id ${filters.direction.toUpperCase()} LIMIT ? OFFSET ?`, values: [...values, pageSize, offset] },
	]);
		return { rows, total: Number(countRows[0]?.total || 0), pageSize, page: filters.page };
	}, { freshMs: 5_000, staleMs: 2 * 60 * 1000 });
	return snapshot.value;
}

export async function getOrder(orderNumber: string) {
	const snapshot = await reliableRead(`order:${orderNumber}`, () => sourceDb().first<Record<string, unknown>>(
		`SELECT o.*, c.created_at customer_since, c.updated_at customer_updated_at
		 FROM orders o LEFT JOIN customers c ON c.id=o.customer_id WHERE o.order_number=? LIMIT 1`,
		[orderNumber],
	), { freshMs: 5_000, staleMs: 2 * 60 * 1000 });
	return snapshot.value;
}

export async function getCustomer(customerId: number, range: DateRangeInput = 'all') {
	const snapshot = await reliableRead(`customer:${customerId}:${rangeCacheKey(range)}`, async () => {
		const db = sourceDb();
		const [customer, orders] = await Promise.all([
		db.first<Record<string, unknown>>(`SELECT c.id,c.name,c.phone,c.address,c.landmark,c.pincode,c.city,c.state,c.created_at,c.updated_at,
			COUNT(o.id) order_count,COALESCE(SUM(o.total),0) lifetime_value,MAX(o.created_at) last_order_at,
			SUM(CASE WHEN o.fulfillment_status='delivered' THEN 1 ELSE 0 END) delivered_orders,
			SUM(CASE WHEN o.fulfillment_status IN ('cancelled','rto') THEN 1 ELSE 0 END) failed_orders
			FROM customers c LEFT JOIN orders o ON o.customer_id=c.id WHERE c.id=? GROUP BY c.id LIMIT 1`, [customerId]),
		db.all<OrderSummary>(`SELECT id,order_number,created_at,name,phone,city,state,total,payment_method,payment_status,
			fulfillment_status,nimbus_status,primary_slug FROM orders WHERE customer_id=? AND ${rangeCondition(range)} ORDER BY created_at DESC,id DESC LIMIT 100`, [customerId]),
		]);
		return { customer, orders };
	}, { freshMs: 5_000, staleMs: 2 * 60 * 1000 });
	return snapshot.value;
}

export async function getCustomers(query: string, page: number, range: DateRangeInput = 'all') {
	const q = query.trim().slice(0, 100);
	const snapshot = await reliableRead(`customers:${q}:${page}:${rangeCacheKey(range)}`, async () => {
		const db = sourceDb();
	const conditions: string[] = [];
	if (q) conditions.push(`(c.name LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\' OR c.city LIKE ? ESCAPE '\\' OR c.state LIKE ? ESCAPE '\\')`);
	const rangeKey = typeof range === 'string' ? range : range.key;
	// A name/phone/city/state search looks up a specific person by identity, not by
	// recent activity — silently hiding a real match because their last order falls
	// outside the current reporting period reads as "this customer doesn't exist."
	if (!q && rangeKey !== 'all') conditions.push(`EXISTS (SELECT 1 FROM orders ro WHERE ro.customer_id=c.id AND ${rangeCondition(range,'ro')})`);
	const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
	const escaped = q.replace(/[\\%_]/g, '\\$&');
	const values = q ? Array(4).fill(`%${escaped}%`) : [];
	const pageSize = 25;
	const safePage = Math.max(1, Math.min(1000, page));
	const [countRows, rows] = await db.batch<Record<string, unknown>>([
		{ sql: `SELECT COUNT(*) total FROM customers c ${where}`, values },
		{ sql: `SELECT c.id,c.name,c.phone,c.city,c.state,c.pincode,c.created_at,c.updated_at,
			COUNT(o.id) order_count,COALESCE(SUM(o.total),0) lifetime_value,MAX(o.created_at) last_order_at,
			SUM(CASE WHEN o.fulfillment_status='delivered' THEN 1 ELSE 0 END) delivered_orders,
			SUM(CASE WHEN o.fulfillment_status IN ('cancelled','rto') THEN 1 ELSE 0 END) failed_orders
			FROM customers c LEFT JOIN orders o ON o.customer_id=c.id AND ${rangeCondition(range, 'o')} ${where}
			GROUP BY c.id ORDER BY lifetime_value DESC,last_order_at DESC LIMIT ? OFFSET ?`, values: [...values, pageSize, (safePage - 1) * pageSize] },
	]);
		return { rows, total: Number(countRows[0]?.total || 0), page: safePage, pageSize };
	}, { freshMs: 5_000, staleMs: 2 * 60 * 1000 });
	return snapshot.value;
}

export async function getFulfillment(range: DateRangeInput = '30d') {
	const snapshot = await reliableRead(`fulfillment:${rangeCacheKey(range)}`, async () => {
		const db = sourceDb();
		const where = rangeCondition(range);
		const [status, failures, aging, products] = await db.batch<Record<string, unknown>>([
		{ sql: `SELECT fulfillment_status status,COUNT(*) orders,COALESCE(SUM(total),0) value,
			AVG(julianday('now')-julianday(created_at)) avg_age_days FROM orders WHERE ${where} GROUP BY fulfillment_status ORDER BY orders DESC` },
		{ sql: `SELECT order_number,created_at,name,phone,city,state,total,nimbus_error FROM orders
			WHERE nimbus_status='failed' AND ${where} ORDER BY created_at DESC LIMIT 50` },
		{ sql: `SELECT CASE WHEN julianday('now')-julianday(created_at)<1 THEN '< 1 day'
			WHEN julianday('now')-julianday(created_at)<3 THEN '1–3 days'
			WHEN julianday('now')-julianday(created_at)<7 THEN '3–7 days' ELSE '7+ days' END bucket,
			COUNT(*) orders,COALESCE(SUM(total),0) value FROM orders
			WHERE fulfillment_status NOT IN ('delivered','cancelled','rto') AND ${where} GROUP BY bucket ORDER BY MIN(julianday('now')-julianday(created_at))` },
		// Per-product fulfillment outcomes. rebook_count marks orders whose
		// shipment was cancelled and recreated under the same order number
		// (BPO address edits) — the webhook follows those to their final state,
		// so delivery % / cancellation % reflect real outcomes, not rebooks.
		{ sql: `SELECT COALESCE(primary_slug,'unknown') slug, COUNT(*) orders,
			SUM(CASE WHEN fulfillment_status='delivered' THEN 1 ELSE 0 END) delivered,
			SUM(CASE WHEN fulfillment_status='cancelled' THEN 1 ELSE 0 END) cancelled,
			SUM(CASE WHEN fulfillment_status='rto' THEN 1 ELSE 0 END) rto,
			SUM(CASE WHEN fulfillment_status IN ('pending','confirmed','in_transit') THEN 1 ELSE 0 END) open,
			SUM(CASE WHEN rebook_count>0 THEN 1 ELSE 0 END) rebooked,
			COALESCE(SUM(total),0) value
			FROM orders WHERE ${where} GROUP BY primary_slug ORDER BY orders DESC LIMIT 20` },
		]);
		return { status, failures, aging, products };
	}, { freshMs: 10_000, staleMs: 10 * 60 * 1000 });
	return { ...snapshot.value, generatedAt: snapshot.generatedAt, stale: snapshot.stale, snapshotSource: snapshot.source };
}

export type ProductPerformance = {
	slug: string;
	orders: number;
	sales: number;
	aov: number;
	customers: number;
	delivered: number;
	failed: number;
	units: number;
	cod_orders: number;
	prepaid_orders: number;
	unclassified_orders: number;
	cod_sales: number;
	prepaid_sales: number;
	cod_delivered: number;
	prepaid_delivered: number;
};

export async function getProductPerformance(range: DateRangeInput, offsetBySlug: ReadonlyMap<string, number> = new Map()) {
	const defaultWhere = rangeCondition(range);
	// Each product may report in its own timezone, so its range window is cut at
	// a different local midnight. One CASE keeps this a single table scan — a
	// query per product would multiply D1 row reads by the size of the catalog.
	const overrides = [...offsetBySlug].filter(([slug, minutes]) => slug && minutes !== IST_OFFSET);
	const values: unknown[] = [];
	let where = defaultWhere;
	if (overrides.length) {
		const branches = overrides
			.map(([slug, minutes]) => {
				values.push(slug);
				return `WHEN ? THEN (${rangeCondition(range, '', 'created_at', minutes)})`;
			})
			.join(' ');
		where = `CASE primary_slug ${branches} ELSE (${defaultWhere}) END`;
	}
	const timezoneKey = overrides.map(([slug, minutes]) => `${slug}:${minutes}`).sort().join(',');
	const snapshot = await reliableRead(`products:${rangeCacheKey(range)}:${timezoneKey}`, () => sourceDb().all<ProductPerformance>(
		`SELECT COALESCE(primary_slug,'unknown') slug,COUNT(*) orders,COALESCE(SUM(total),0) sales,
		 COALESCE(AVG(total),0) aov,COUNT(DISTINCT phone) customers,
		 SUM(CASE WHEN fulfillment_status='delivered' THEN 1 ELSE 0 END) delivered,
		 SUM(CASE WHEN fulfillment_status IN ('cancelled','rto') THEN 1 ELSE 0 END) failed,
		 COALESCE(SUM(CAST(json_extract(items_json,'$[0].qty') AS INTEGER)),0) units,
		 SUM(CASE WHEN payment_method='cod' THEN 1 ELSE 0 END) cod_orders,
		 SUM(CASE WHEN payment_method='online_requested' THEN 1 ELSE 0 END) prepaid_orders,
		 SUM(CASE WHEN payment_method NOT IN ('cod','online_requested') OR payment_method IS NULL THEN 1 ELSE 0 END) unclassified_orders,
		 COALESCE(SUM(CASE WHEN payment_method='cod' THEN total ELSE 0 END),0) cod_sales,
		 COALESCE(SUM(CASE WHEN payment_method='online_requested' THEN total ELSE 0 END),0) prepaid_sales,
		 SUM(CASE WHEN payment_method='cod' AND fulfillment_status='delivered' THEN 1 ELSE 0 END) cod_delivered,
		 SUM(CASE WHEN payment_method='online_requested' AND fulfillment_status='delivered' THEN 1 ELSE 0 END) prepaid_delivered
		 FROM orders WHERE ${where} GROUP BY primary_slug ORDER BY sales DESC`,
		values,
	), { freshMs: 20_000, persist: true });
	return snapshot.value;
}

export type CheckoutIntelligence = {
	totals: Record<string, number>;
	dailyFormFunnel: Array<Record<string, unknown>>;
	formProducts: Array<Record<string, unknown>>;
	formPayment: Array<Record<string, unknown>>;
	payment: Array<Record<string, unknown>>;
	dailyOrders: Array<Record<string, unknown>>;
	dailySessions: Array<Record<string, unknown>>;
	dailyAbandoned: Array<Record<string, unknown>>;
	sessionSources: Array<Record<string, unknown>>;
	devices: Array<Record<string, unknown>>;
	hours: Array<Record<string, unknown>>;
	abandonedProducts: Array<Record<string, unknown>>;
	abandonedStates: Array<Record<string, unknown>>;
	abandonedAge: Array<Record<string, unknown>>;
};

export async function getCheckoutIntelligence(range: DateRangeInput): Promise<CheckoutIntelligence & SnapshotMetadata> {
	const snapshot = await reliableRead(`checkout:${rangeCacheKey(range)}`, async (): Promise<CheckoutIntelligence> => {
		const db = sourceDb();
		const orderWhere = rangeCondition(range, 'o');
		const sessionWhere = rangeCondition(range, 's');
		const abandonedWhere = rangeCondition(range, 'a');
		// Funnel ranges are cohorts by the time the form was opened. A person who
		// purchases later remains attached to the journey that started in this range.
		const formWhere = rangeCondition(range, 'f', 'opened_at');
		const [totalRows, dailyFormFunnel, formProducts, formPayment, payment, dailyOrders, dailySessions, dailyAbandoned, sessionSources, devices, hours, abandonedProducts, abandonedStates, abandonedAge] = await db.batch<Record<string, unknown>>([
		{ sql: `SELECT
			(SELECT COUNT(*) FROM sessions s WHERE ${sessionWhere}) sessions,
			(SELECT COUNT(*) FROM orders o WHERE ${orderWhere}) orders,
			(SELECT COUNT(*) FROM checkout_form_funnels f WHERE f.opened_at IS NOT NULL AND ${formWhere}) form_opens,
			(SELECT COUNT(*) FROM checkout_form_funnels f WHERE f.filled_at IS NOT NULL AND ${formWhere}) form_fills,
			(SELECT COUNT(*) FROM checkout_form_funnels f WHERE f.purchased_at IS NOT NULL AND ${formWhere}) form_purchases,
			(SELECT COUNT(DISTINCT f.browser_id) FROM checkout_form_funnels f WHERE f.opened_at IS NOT NULL AND ${formWhere}) unique_openers,
			(SELECT COUNT(DISTINCT CASE WHEN f.filled_at IS NOT NULL THEN f.browser_id END) FROM checkout_form_funnels f WHERE ${formWhere}) unique_fillers,
			(SELECT COUNT(DISTINCT CASE WHEN f.purchased_at IS NOT NULL THEN f.browser_id END) FROM checkout_form_funnels f WHERE ${formWhere}) unique_buyers,
			(SELECT COUNT(*) FROM abandoned_checkouts a WHERE ${abandonedWhere}) abandoned,
			(SELECT COUNT(*) FROM abandoned_checkouts a WHERE ${abandonedWhere} AND a.recovered=0) open_abandoned,
			(SELECT COUNT(*) FROM abandoned_checkouts a WHERE ${abandonedWhere} AND a.recovered=1) recovered,
			(SELECT COALESCE(SUM(a.price),0) FROM abandoned_checkouts a WHERE ${abandonedWhere} AND a.recovered=0) open_value` },
		{ sql: `SELECT date(f.opened_at,'+330 minutes') day,COUNT(*) opens,
			SUM(CASE WHEN f.filled_at IS NOT NULL THEN 1 ELSE 0 END) fills,
			SUM(CASE WHEN f.purchased_at IS NOT NULL THEN 1 ELSE 0 END) purchases
			FROM checkout_form_funnels f WHERE f.opened_at IS NOT NULL AND ${formWhere} GROUP BY day ORDER BY day` },
		{ sql: `SELECT f.slug,COALESCE(NULLIF(f.product_title,''),f.slug) product,COUNT(*) opens,
			SUM(CASE WHEN f.filled_at IS NOT NULL THEN 1 ELSE 0 END) fills,
			SUM(CASE WHEN f.purchased_at IS NOT NULL THEN 1 ELSE 0 END) purchases,
			COUNT(DISTINCT f.browser_id) people
			FROM checkout_form_funnels f WHERE f.opened_at IS NOT NULL AND ${formWhere}
			GROUP BY f.slug,product ORDER BY opens DESC,purchases DESC LIMIT 30` },
		{ sql: `SELECT COALESCE(NULLIF(f.payment_mode,''),'unknown') method,COUNT(*) opens,
			SUM(CASE WHEN f.filled_at IS NOT NULL THEN 1 ELSE 0 END) fills,
			SUM(CASE WHEN f.purchased_at IS NOT NULL THEN 1 ELSE 0 END) purchases
			FROM checkout_form_funnels f WHERE f.opened_at IS NOT NULL AND ${formWhere}
			GROUP BY method ORDER BY opens DESC` },
		{ sql: `SELECT CASE WHEN o.payment_method='cod' THEN 'cod' WHEN o.payment_method='online_requested' THEN 'prepaid' ELSE 'unclassified' END method,
			COUNT(*) orders,COALESCE(SUM(o.total),0) sales,COALESCE(AVG(o.total),0) aov,
			SUM(CASE WHEN o.fulfillment_status='delivered' THEN 1 ELSE 0 END) delivered,
			SUM(CASE WHEN o.fulfillment_status IN ('cancelled','rto') THEN 1 ELSE 0 END) failed
			FROM orders o WHERE ${orderWhere} GROUP BY method ORDER BY orders DESC` },
		{ sql: `SELECT date(o.created_at,'+330 minutes') day,
			SUM(CASE WHEN o.payment_method='cod' THEN 1 ELSE 0 END) cod,
			SUM(CASE WHEN o.payment_method='online_requested' THEN 1 ELSE 0 END) prepaid,
			SUM(CASE WHEN o.payment_method NOT IN ('cod','online_requested') OR o.payment_method IS NULL THEN 1 ELSE 0 END) unclassified,
			COUNT(*) orders FROM orders o WHERE ${orderWhere} GROUP BY day ORDER BY day` },
		{ sql: `SELECT date(s.created_at,'+330 minutes') day,COUNT(*) sessions FROM sessions s WHERE ${sessionWhere} GROUP BY day ORDER BY day` },
		{ sql: `SELECT date(a.created_at,'+330 minutes') day,COUNT(*) checkouts,
			SUM(CASE WHEN a.recovered=1 THEN 1 ELSE 0 END) recovered,
			SUM(CASE WHEN a.recovered=0 THEN 1 ELSE 0 END) open FROM abandoned_checkouts a WHERE ${abandonedWhere} GROUP BY day ORDER BY day` },
		{ sql: `SELECT COALESCE(NULLIF(s.utm_source,''),'Direct / unknown') source,COUNT(*) sessions
			FROM sessions s WHERE ${sessionWhere} GROUP BY source ORDER BY sessions DESC LIMIT 12` },
		{ sql: `SELECT CASE
			WHEN s.user_agent LIKE '%iPad%' OR s.user_agent LIKE '%Tablet%' THEN 'Tablet'
			WHEN s.user_agent LIKE '%Mobile%' OR s.user_agent LIKE '%Android%' OR s.user_agent LIKE '%iPhone%' THEN 'Mobile'
			WHEN s.user_agent IS NULL OR s.user_agent='' THEN 'Unknown' ELSE 'Desktop' END device,COUNT(*) sessions
			FROM sessions s WHERE ${sessionWhere} GROUP BY device ORDER BY sessions DESC` },
		{ sql: `SELECT CAST(strftime('%H',s.created_at,'+330 minutes') AS INTEGER) hour,COUNT(*) sessions
			FROM sessions s WHERE ${sessionWhere} GROUP BY hour ORDER BY hour` },
		{ sql: `SELECT COALESCE(NULLIF(a.slug,''),'Unknown product') slug,COALESCE(NULLIF(a.product_title,''),a.slug,'Unknown product') product,
			COUNT(*) checkouts,SUM(CASE WHEN a.recovered=0 THEN 1 ELSE 0 END) open,
			SUM(CASE WHEN a.recovered=1 THEN 1 ELSE 0 END) recovered,COALESCE(SUM(CASE WHEN a.recovered=0 THEN a.price ELSE 0 END),0) open_value
			FROM abandoned_checkouts a WHERE ${abandonedWhere} GROUP BY slug,product ORDER BY open DESC,checkouts DESC LIMIT 20` },
		{ sql: `SELECT COALESCE(NULLIF(a.state,''),'Unknown') state,COUNT(*) checkouts,
			SUM(CASE WHEN a.recovered=0 THEN 1 ELSE 0 END) open,SUM(CASE WHEN a.recovered=1 THEN 1 ELSE 0 END) recovered
			FROM abandoned_checkouts a WHERE ${abandonedWhere} GROUP BY state ORDER BY checkouts DESC LIMIT 12` },
		{ sql: `SELECT CASE WHEN julianday('now')-julianday(a.created_at)<1 THEN '< 24 hours'
			WHEN julianday('now')-julianday(a.created_at)<3 THEN '1–3 days'
			WHEN julianday('now')-julianday(a.created_at)<7 THEN '3–7 days'
			WHEN julianday('now')-julianday(a.created_at)<30 THEN '7–30 days' ELSE '30+ days' END bucket,
			COUNT(*) checkouts,COALESCE(SUM(a.price),0) value,MIN(julianday('now')-julianday(a.created_at)) bucket_order
			FROM abandoned_checkouts a WHERE ${abandonedWhere} AND a.recovered=0 GROUP BY bucket ORDER BY bucket_order` },
		]);
		return {
			totals: { sessions: 0, orders: 0, form_opens: 0, form_fills: 0, form_purchases: 0, unique_openers: 0, unique_fillers: 0, unique_buyers: 0, abandoned: 0, open_abandoned: 0, recovered: 0, open_value: 0, ...(totalRows[0] || {}) } as Record<string, number>,
			dailyFormFunnel, formProducts, formPayment,
			payment, dailyOrders, dailySessions, dailyAbandoned, sessionSources, devices, hours, abandonedProducts, abandonedStates, abandonedAge,
		};
	}, { freshMs: 30_000, persist: true });
	return { ...snapshot.value, generatedAt: snapshot.generatedAt, stale: snapshot.stale, snapshotSource: snapshot.source };
}

export async function getProductInsight(slug: string, range: DateRangeInput, offsetMinutes = 330) {
	const snapshot = await reliableRead(`product:${slug}:${rangeCacheKey(range)}:${offsetMinutes}`, async () => {
		const db = sourceDb();
		// Day buckets follow the product's own reporting timezone so a store selling
		// into another region isn't forced to read its days in IST.
		const dayOffset = sqliteOffsetModifier(offsetMinutes);
		const where = rangeCondition(range, 'o', 'created_at', offsetMinutes);
		const abandonedWhere = rangeCondition(range, 'a', 'created_at', offsetMinutes);
		const values = [slug];
		const [summary, daily, states, variants, abandoned] = await db.batch<Record<string, unknown>>([
		{ sql: `SELECT COUNT(*) orders,COALESCE(SUM(o.total),0) sales,COALESCE(AVG(o.total),0) aov,
			COUNT(DISTINCT o.phone) customers,
			SUM(CASE WHEN o.payment_method='cod' THEN 1 ELSE 0 END) cod_orders,
			SUM(CASE WHEN o.payment_method='online_requested' THEN 1 ELSE 0 END) prepaid_orders,
			SUM(CASE WHEN o.payment_method NOT IN ('cod','online_requested') OR o.payment_method IS NULL THEN 1 ELSE 0 END) unclassified_orders,
			COALESCE(SUM(CASE WHEN o.payment_method='cod' THEN o.total ELSE 0 END),0) cod_sales,
			COALESCE(SUM(CASE WHEN o.payment_method='online_requested' THEN o.total ELSE 0 END),0) prepaid_sales,
			SUM(CASE WHEN o.payment_method='cod' AND o.fulfillment_status='delivered' THEN 1 ELSE 0 END) cod_delivered,
			SUM(CASE WHEN o.payment_method='online_requested' AND o.fulfillment_status='delivered' THEN 1 ELSE 0 END) prepaid_delivered
			FROM orders o WHERE ${where} AND o.primary_slug=?`, values },
		{ sql: `SELECT date(o.created_at,'${dayOffset}') day,
			SUM(CASE WHEN o.payment_method='cod' THEN 1 ELSE 0 END) cod,
			SUM(CASE WHEN o.payment_method='online_requested' THEN 1 ELSE 0 END) prepaid,
			COUNT(*) orders FROM orders o WHERE ${where} AND o.primary_slug=? GROUP BY day ORDER BY day`, values },
		{ sql: `SELECT COALESCE(NULLIF(o.state,''),'Unknown') state,COUNT(*) orders,
			SUM(CASE WHEN o.payment_method='cod' THEN 1 ELSE 0 END) cod,
			SUM(CASE WHEN o.payment_method='online_requested' THEN 1 ELSE 0 END) prepaid,
			COALESCE(SUM(o.total),0) sales FROM orders o WHERE ${where} AND o.primary_slug=? GROUP BY state ORDER BY orders DESC LIMIT 12`, values },
		{ sql: `SELECT COALESCE(json_extract(o.items_json,'$[0].variant'),'Unknown variant') variant,
			COALESCE(SUM(CAST(json_extract(o.items_json,'$[0].qty') AS INTEGER)),0) units,COUNT(*) orders,COALESCE(SUM(o.total),0) sales
			FROM orders o WHERE ${where} AND o.primary_slug=? GROUP BY variant ORDER BY units DESC`, values },
		{ sql: `SELECT COUNT(*) checkouts,SUM(CASE WHEN a.recovered=0 THEN 1 ELSE 0 END) open,
			SUM(CASE WHEN a.recovered=1 THEN 1 ELSE 0 END) recovered,COALESCE(SUM(CASE WHEN a.recovered=0 THEN a.price ELSE 0 END),0) open_value
			FROM abandoned_checkouts a WHERE ${abandonedWhere} AND a.slug=?`, values },
		]);
		return { summary: summary[0] || {}, daily, states, variants, abandoned: abandoned[0] || {} };
	}, { freshMs: 20_000, persist: true });
	return { ...snapshot.value, generatedAt: snapshot.generatedAt, stale: snapshot.stale, snapshotSource: snapshot.source };
}

export async function getAnalytics(range: DateRangeInput) {
	const snapshot = await reliableRead(`analytics:${rangeCacheKey(range)}`, async () => {
		const db = sourceDb();
		const where = rangeCondition(range, 'o');
		const sessionWhere = rangeCondition(range, 's');
		const [daily, source, campaign, products, payments, cohorts, sessionRows] = await db.batch<Record<string, unknown>>([
		{ sql: `SELECT date(o.created_at,'+330 minutes') day,COUNT(*) orders,COUNT(DISTINCT o.phone) customers,
			COALESCE(SUM(o.total),0) sales,COALESCE(AVG(o.total),0) aov,
			SUM(CASE WHEN o.payment_method='cod' THEN 1 ELSE 0 END) cod,
			SUM(CASE WHEN o.payment_method='online_requested' THEN 1 ELSE 0 END) prepaid,
			SUM(CASE WHEN o.payment_method NOT IN ('cod','online_requested') OR o.payment_method IS NULL THEN 1 ELSE 0 END) unclassified
			FROM orders o WHERE ${where} GROUP BY day ORDER BY day` },
		{ sql: `SELECT COALESCE(NULLIF(o.utm_source,''),'Direct / unknown') source,COUNT(*) orders,
			COALESCE(SUM(o.total),0) sales,COUNT(DISTINCT o.phone) customers FROM orders o WHERE ${where} GROUP BY source ORDER BY sales DESC` },
		{ sql: `SELECT COALESCE(NULLIF(o.utm_campaign,''),'Unattributed') campaign,COUNT(*) orders,COALESCE(SUM(o.total),0) sales
			FROM orders o WHERE ${where} GROUP BY campaign ORDER BY sales DESC LIMIT 12` },
		{ sql: `SELECT COALESCE(o.primary_slug,'unknown') slug,COUNT(*) orders,COALESCE(SUM(o.total),0) sales,
			COALESCE(AVG(o.total),0) aov,SUM(CASE WHEN o.fulfillment_status='delivered' THEN 1 ELSE 0 END) delivered,
			SUM(CASE WHEN o.fulfillment_status IN ('cancelled','rto') THEN 1 ELSE 0 END) failed
			FROM orders o WHERE ${where} GROUP BY slug ORDER BY sales DESC` },
		{ sql: `SELECT CASE WHEN o.payment_method='cod' THEN 'cod' WHEN o.payment_method='online_requested' THEN 'prepaid' ELSE 'unclassified' END method,
			COUNT(*) orders,COALESCE(SUM(o.total),0) sales,COALESCE(AVG(o.total),0) aov,
			SUM(CASE WHEN o.payment_status='paid' THEN 1 ELSE 0 END) paid,
			SUM(CASE WHEN o.fulfillment_status='delivered' THEN 1 ELSE 0 END) delivered,
			SUM(CASE WHEN o.fulfillment_status IN ('cancelled','rto') THEN 1 ELSE 0 END) failed
			FROM orders o WHERE ${where} GROUP BY method` },
		{ sql: `WITH first_orders AS (SELECT phone,MIN(date(created_at,'start of month')) cohort FROM orders GROUP BY phone)
			SELECT f.cohort,COUNT(DISTINCT f.phone) customers,COUNT(o.id) orders,COALESCE(SUM(o.total),0) sales
			FROM first_orders f JOIN orders o ON o.phone=f.phone WHERE ${where} GROUP BY f.cohort ORDER BY f.cohort DESC LIMIT 12` },
		{ sql: `SELECT COUNT(*) sessions FROM sessions s WHERE ${sessionWhere}` },
		]);
		return { daily, source, campaign, products, payments, cohorts, sessions: Number(sessionRows[0]?.sessions || 0) };
	}, { freshMs: 30_000, persist: true });
	return { ...snapshot.value, generatedAt: snapshot.generatedAt, stale: snapshot.stale, snapshotSource: snapshot.source };
}

export async function getAcquisition(range: DateRangeInput) {
	const snapshot = await reliableRead(`acquisition:${rangeCacheKey(range)}`, async () => {
		const where = rangeCondition(range, 'o');
		const [source, campaign] = await sourceDb().batch<Record<string, unknown>>([
			{ sql: `SELECT COALESCE(NULLIF(o.utm_source,''),'Direct / unknown') source,COUNT(*) orders,
				COALESCE(SUM(o.total),0) sales,COUNT(DISTINCT o.phone) customers FROM orders o WHERE ${where} GROUP BY source ORDER BY sales DESC` },
			{ sql: `SELECT COALESCE(NULLIF(o.utm_campaign,''),'Unattributed') campaign,COUNT(*) orders,COALESCE(SUM(o.total),0) sales
				FROM orders o WHERE ${where} GROUP BY campaign ORDER BY sales DESC LIMIT 12` },
		]);
		return { source, campaign };
	}, { freshMs: 30_000, persist: true });
	return { ...snapshot.value, generatedAt: snapshot.generatedAt, stale: snapshot.stale, snapshotSource: snapshot.source };
}

export type RecoveryMethod = 'cod' | 'prepaid';
export type RecoveryLead = {
	key: string;
	aliases: string[];
	method: RecoveryMethod;
	created_at: string;
	name: string;
	phone: string;
	address: string;
	landmark: string;
	pincode: string;
	city: string;
	state: string;
	slug: string;
	product: string;
	variant: string;
	amount: number;
	reference: string;
	provider: string;
	source: 'checkout_capture' | 'pending_payment';
};

export type RecoveryFilters = { method: 'all' | RecoveryMethod; query: string };

export function parseRecoveryFilters(params: URLSearchParams): RecoveryFilters {
	const method = ['cod', 'prepaid'].includes(params.get('method') || '') ? params.get('method') as RecoveryMethod : 'all';
	return { method, query: (params.get('q') || '').trim().slice(0, 100) };
}

export async function getRecoveryLeads(range: DateRangeInput, filters: RecoveryFilters) {
	const snapshot = await reliableRead(`recovery:${rangeCacheKey(range)}:${filters.method}:${filters.query}`, async () => {
		const [capturedRows, prepaidRows] = await sourceDb().batch<Record<string, unknown>>([
		{ sql: capturedRecoverySql(rangeCondition(range, 'a', 'updated_at')) },
		{ sql: pendingRecoverySql(rangeCondition(range, 'p')) },
	]);
	const text = (value: unknown) => value == null ? '' : String(value);
	type Candidate = Omit<RecoveryLead, 'aliases'>;
	const prepaid = prepaidRows.map((row): Candidate => ({
		key: `prepaid:${text(row.txnid)}`, method: 'prepaid', created_at: text(row.created_at), name: text(row.name), phone: text(row.phone),
		address: text(row.address), landmark: text(row.landmark), pincode: text(row.pincode), city: text(row.city), state: text(row.state),
		slug: text(row.slug), product: text(row.product) || 'Unknown product', variant: text(row.variant), amount: Number(row.amount || 0),
		reference: text(row.txnid), provider: text(row.provider) || 'payu', source: 'pending_payment',
	}));
	const captured = capturedRows.map((row): Candidate => {
		const mode = text(row.checkout_mode) || 'unknown';
		const method: RecoveryMethod = mode === 'prepaid' ? 'prepaid' : 'cod';
		return {
			key: `${method}:${text(row.id)}`, method, created_at: text(row.created_at), name: text(row.name), phone: text(row.phone),
			address: text(row.address), landmark: text(row.landmark), pincode: text(row.pincode), city: text(row.city), state: text(row.state),
			slug: text(row.slug), product: text(row.product) || 'Unknown product', variant: text(row.variant), amount: Number(row.amount || 0),
			reference: text(row.id), provider: '', source: 'checkout_capture',
		};
	});
	const consolidated = consolidateRecoveryLeads([...prepaid, ...captured]) as RecoveryLead[];
	const cod = consolidated.filter((lead) => lead.method === 'cod');
	const allPrepaid = consolidated.filter((lead) => lead.method === 'prepaid');
	const counts = { cod: cod.length, prepaid: allPrepaid.length, total: consolidated.length, codValue: cod.reduce((sum,lead)=>sum+lead.amount,0), prepaidValue: allPrepaid.reduce((sum,lead)=>sum+lead.amount,0) };
	const leads = consolidated.filter((lead) => {
		if (filters.method !== 'all' && lead.method !== filters.method) return false;
		const haystack = [lead.product,lead.slug,lead.variant,lead.name,lead.phone,lead.city,lead.state,lead.pincode].join(' ').toLowerCase();
		return matchesWordQuery(haystack, filters.query);
	}).sort((a,b)=>b.created_at.localeCompare(a.created_at));
		return { leads, counts };
	}, { freshMs: 10_000, staleMs: 5 * 60 * 1000 });
	return snapshot.value;
}

export async function getSystemReadiness(range: DateRangeInput = 'all') {
	const snapshot = await reliableRead(`system:${rangeCacheKey(range)}`, async () => {
		const db = sourceDb();
		const orderWhere = rangeCondition(range, 'o');
		const customerWhere = rangeCondition(range, 'c');
		const sessionWhere = rangeCondition(range, 's');
		const abandonedWhere = rangeCondition(range, 'a');
		const pendingWhere = rangeCondition(range, 'p');
		const [counts, freshest, migrations, settings] = await db.batch<Record<string, unknown>>([
		{ sql: `SELECT (SELECT COUNT(*) FROM orders o WHERE ${orderWhere}) orders,(SELECT COUNT(*) FROM customers c WHERE ${customerWhere}) customers,
			(SELECT COUNT(*) FROM sessions s WHERE ${sessionWhere}) sessions,(SELECT COUNT(*) FROM abandoned_checkouts a WHERE ${abandonedWhere}) abandoned,
			(SELECT COUNT(*) FROM pending_payments p WHERE ${pendingWhere}) pending_payments` },
		{ sql: `SELECT MAX(o.created_at) newest_order,MIN(o.created_at) oldest_order,
			MAX(o.fulfillment_updated_at) newest_fulfillment FROM orders o WHERE ${orderWhere}` },
		{ sql: `SELECT name,applied_at FROM d1_migrations ORDER BY id DESC LIMIT 20` },
		{ sql: `SELECT key,CASE WHEN value IS NULL OR value='' THEN 'not_configured' ELSE 'configured' END state,updated_at
			FROM settings ORDER BY key` },
		]);
		return { counts: counts[0] || {}, freshest: freshest[0] || {}, migrations, settings };
	}, { freshMs: 30_000, persist: true });
	return { ...snapshot.value, generatedAt: snapshot.generatedAt, stale: snapshot.stale, snapshotSource: snapshot.source };
}
