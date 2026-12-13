import { env } from 'cloudflare:workers';
import { transliterateHindiForNimbus } from './hindi-transliteration';
import { extractNimbusReferences, type NimbusReferences } from './nimbus-webhook';
import {
	resolveLegacyNimbusCreds,
	resolveNimbusAccountById,
	resolveNimbusAccountForOrder,
	type NimbusCreds,
} from './nimbus-accounts';

// Source of truth: the supplied NimbusPost Postman collection.
// Every request uses NP-API-KEY against https://ship.nimbuspost.com/api.
const NIMBUS_BASE = 'https://ship.nimbuspost.com/api';

export type NimbusOrder = {
	orderNumber: string;
	name: string;
	phone: string;
	address: string;
	landmark?: string | null;
	pincode: string;
	city: string;
	state: string;
	paymentMethod: 'cod' | 'online_requested';
	total: number;
	items: { title: string; variant?: string; price: number; qty: number; slug: string; grams?: number; sku?: string }[];
};

export type NimbusResult = {
	ok: boolean;
	id?: string;
	orderId?: string;
	shipmentId?: string;
	awb?: string;
	accountId?: string;
	accountName?: string;
	error?: string;
	skipped?: boolean;
};
export type { NimbusCreds } from './nimbus-accounts';
export type NimbusWarehouse = { id: string; name: string; pincode?: string };

type NimbusJson = {
	status?: boolean | string | number;
	success?: boolean;
	message?: string;
	error?: string;
	errors?: unknown;
	id?: string | number;
	order_id?: string | number;
	shipment_id?: string | number;
	awb_number?: string | number;
	data?: unknown;
};

function clean(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	return trimmed || undefined;
}

export async function resolveNimbusCreds(accountId?: string): Promise<NimbusCreds> {
	if (accountId) {
		const account = await resolveNimbusAccountById(accountId);
		return account || {};
	}
	return resolveLegacyNimbusCreds();
}

export async function nimbusConfigured(): Promise<boolean> {
	const selected = await resolveNimbusAccountForOrder([]);
	return !!selected.account?.apiKey;
}

function errorText(data: NimbusJson | null, status: number): string {
	if (data?.error) return data.error.slice(0, 500);
	if (data?.message) return data.message.slice(0, 500);
	if (data?.errors) {
		try { return JSON.stringify(data.errors).slice(0, 500); } catch { /* ignored */ }
	}
	return `Nimbus API returned HTTP ${status}.`;
}

function isExplicitFailure(data: NimbusJson | null): boolean {
	if (!data) return false;
	if (data.success === false || data.status === false || data.status === 0) return true;
	return typeof data.status === 'string' && ['false', 'failed', 'error'].includes(data.status.toLowerCase());
}

function rowsFrom(data: NimbusJson | null): unknown[] {
	if (!data) return [];
	if (Array.isArray(data)) return data;
	if (Array.isArray(data.data)) return data.data;
	if (data.data && typeof data.data === 'object') {
		const nested = data.data as Record<string, unknown>;
		if (Array.isArray(nested.data)) return nested.data;
		if (Array.isArray(nested.warehouses)) return nested.warehouses;
	}
	return [];
}

function resultReferences(data: NimbusJson | null): NimbusReferences {
	if (!data) return {};
	const references = extractNimbusReferences(data);
	// Nimbus /orders/create may return the created order ID directly in `data`.
	if (!references.orderId && !references.id && (typeof data.data === 'string' || typeof data.data === 'number')) {
		references.orderId = String(data.data).trim() || undefined;
	}
	return references;
}

export async function fetchNimbusWarehouses(apiKeyOverride?: string, accountId?: string): Promise<{
	ok: boolean;
	warehouses?: NimbusWarehouse[];
	error?: string;
}> {
	const saved = accountId
		? (await resolveNimbusAccountById(accountId, true)) || {}
		: await resolveNimbusCreds();
	const apiKey = clean(apiKeyOverride) || saved.apiKey;
	if (!apiKey) return { ok: false, error: 'Enter your NimbusPost API key.' };

	try {
		const res = await fetch(`${NIMBUS_BASE}/warehouse`, { headers: { 'NP-API-KEY': apiKey } });
		const data = (await res.json().catch(() => null)) as NimbusJson | null;
		if (!res.ok || isExplicitFailure(data)) return { ok: false, error: errorText(data, res.status) };
		const warehouses = rowsFrom(data).map((value: unknown) => {
			const row = value && typeof value === 'object' ? value as Record<string, unknown> : {};
			const pincode = String(row.zip ?? row.pincode ?? row.postcode ?? row.warehouse_pincode ?? '').replace(/\D/g, '').slice(-6);
			return {
				id: String(row.id ?? row.warehouse_id ?? ''),
				name: String(row.name ?? row.warehouse_name ?? ''),
				...(pincode ? { pincode } : {}),
			};
		}).filter((row) => row.id);
		return { ok: true, warehouses };
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : 'Could not fetch Nimbus warehouses.' };
	}
}

export async function testNimbusConnection(accountId?: string) {
	return fetchNimbusWarehouses(undefined, accountId);
}

export async function pushOrderToNimbus(order: NimbusOrder, preferredAccountId?: string | null): Promise<NimbusResult> {
	const selected = await resolveNimbusAccountForOrder(order.items.map((item) => item.slug), preferredAccountId);
	const account_ = selected.account;
	if (!account_?.apiKey) {
		return { ok: false, error: selected.error || 'Nimbus API key is not configured.', skipped: true };
	}
	const c = account_;
	const account = {
		accountId: c.id,
		accountName: c.name,
	};

	let preparedOrder: NimbusOrder;
	try {
		const e = env as typeof env & {
			GEMINI_API_KEY?: string;
		};
		const recipient = await transliterateHindiForNimbus({
			name: order.name,
			address: order.address,
			landmark: order.landmark,
			city: order.city,
			state: order.state,
		}, {
			apiKey: e.GEMINI_API_KEY,
		});
		preparedOrder = { ...order, ...recipient };
	} catch (err) {
		return {
			ok: false,
			...account,
			error: err instanceof Error ? err.message.slice(0, 500) : 'Hindi address transliteration failed.',
		};
	}

	const form = buildNimbusOrderForm(preparedOrder, c);

	try {
		const res = await fetch(`${NIMBUS_BASE}/orders/create`, {
			method: 'POST',
			headers: { 'NP-API-KEY': c.apiKey! },
			body: form,
		});
		const data = (await res.json().catch(() => null)) as NimbusJson | null;
		if (!res.ok || isExplicitFailure(data)) return { ok: false, ...account, error: errorText(data, res.status) };
		const references = resultReferences(data);
		return {
			ok: true,
			...account,
			id: references.orderId || references.id || references.shipmentId || references.awb,
			orderId: references.orderId || references.id,
			shipmentId: references.shipmentId,
			awb: references.awb,
		};
	} catch (err) {
		return { ok: false, ...account, error: err instanceof Error ? err.message : 'Nimbus shipment request failed.' };
	}
}

async function fetchNimbusReference(path: string, apiKey: string): Promise<NimbusReferences> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 1_350);
	try {
		const response = await fetch(`${NIMBUS_BASE}${path}`, {
			headers: { 'NP-API-KEY': apiKey },
			signal: controller.signal,
		});
		if (!response.ok) return {};
		const data = await response.json().catch(() => null);
		return extractNimbusReferences(data);
	} catch {
		return {};
	} finally {
		clearTimeout(timeout);
	}
}

/**
 * Manual Nimbus orders receive an AWB only after staff ship them. On the first
 * webhook, resolve that AWB to the original order. At most two short reads are
 * made so the webhook always remains inside Nimbus's five-second deadline.
 */
export async function resolveNimbusReferencesByAwb(awb: string, accountId?: string): Promise<NimbusReferences> {
	const credentials = accountId
		? await resolveNimbusAccountById(accountId, true)
		: (await resolveNimbusAccountForOrder([])).account;
	if (!credentials?.apiKey) return { awb };
	const tracked = await fetchNimbusReference(`/shipments/track_awb/${encodeURIComponent(awb)}`, credentials.apiKey);
	const references = { awb, ...tracked };
	if (!references.orderNumber && references.shipmentId) {
		const shipment = await fetchNimbusReference(`/shipments/${encodeURIComponent(references.shipmentId)}`, credentials.apiKey);
		return { ...references, ...shipment, awb: shipment.awb || references.awb };
	}
	return references;
}

/** Per-piece shipping weight (grams) inferred from the product name. */
function perPieceGrams(title: string): number {
	const t = title.toLowerCase();
	if (t.includes('glass')) return 350; // wood-glass products: 0.35 kg/piece
	if (t.includes('oil')) return 220; // nabhi-oil products: 0.22 kg/piece
	return 300; // sensible default for anything else
}

/** Pieces in a variant, e.g. "Pack of 2" → 2, "Default Title" → 1. */
function packSize(variant?: string | null): number {
	const n = variant ? parseInt(variant.match(/\d+/)?.[0] || '1', 10) : 1;
	return Number.isFinite(n) && n > 0 ? n : 1;
}

/** Total order weight (grams) = Σ pieces × per-piece weight, pack-of-N aware. */
export function orderWeightGrams(items: NimbusOrder['items']): number {
	const total = items.reduce((sum, item) => {
		if (Number.isFinite(item.grams) && Number(item.grams) > 0) return sum + item.qty * Number(item.grams);
		const pieces = item.qty * packSize(item.variant);
		return sum + pieces * perPieceGrams(item.title);
	}, 0);
	return Math.max(50, Math.round(total));
}

/** Builds the NimbusPost /orders/create form body (shared with the diagnostic). */
export function buildNimbusOrderForm(order: NimbusOrder, c: NimbusCreds): FormData {
	const names = order.name.trim().split(/\s+/);
	const weightGrams = orderWeightGrams(order.items);
	const form = new FormData();
	form.set('order_number', order.orderNumber);
	form.set('payment_method', order.paymentMethod === 'cod' ? 'COD' : 'prepaid');
	form.set('amount', String(order.total));
	form.set('fname', names.shift() || order.name);
	form.set('lname', names.join(' ') || '-');
	form.set('address', order.address);
	form.set('address_2', order.landmark || '');
	form.set('phone', order.phone);
	form.set('city', order.city);
	form.set('state', order.state);
	form.set('country', 'India');
	form.set('pincode', order.pincode);
	// Pickup + RTO warehouse (from Settings) — without a warehouse Nimbus can't
	// schedule pickup or finalise package details.
	if (c.pickupWarehouseId) form.set('warehouse_id', c.pickupWarehouseId);
	if (c.rtoWarehouseId || c.pickupWarehouseId) form.set('rto_warehouse_id', c.rtoWarehouseId || c.pickupWarehouseId!);
	// Package weight (grams) + dimensions (cm).
	form.set('weight', String(weightGrams));
	form.set('length', '12');
	form.set('breadth', '10');
	form.set('height', '8');
	order.items.forEach((item, index) => {
		form.set(`products[${index}][name]`, `${item.title}${item.variant ? ` (${item.variant})` : ''}`);
		form.set(`products[${index}][qty]`, String(item.qty));
		form.set(`products[${index}][price]`, String(item.price));
		form.set(`products[${index}][sku]`, item.sku || item.slug);
	});
	return form;
}
