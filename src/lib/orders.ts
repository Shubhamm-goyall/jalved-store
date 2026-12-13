import { env } from 'cloudflare:workers';
import type { Product } from './format';
import { getCatalog } from './catalog';
import { isTransientD1Error, withD1Retry } from './d1-retry';
import { sendDurableMetaEvent } from './meta';
import { pushOrderToNimbus } from './nimbus';
import { BLOCKED_DESTINATION_MESSAGE, isBlockedDestination } from './serviceability';
import {
	COD_ATOMIC_INSERT_GUARD_SQL,
	COD_DUPLICATE_WINDOWS,
	codAtomicGuardBindings,
	codDuplicateLookupSql,
	type CodDuplicateReason,
} from './order-dedup';

export type OrderItem = {
	slug: string;
	title: string;
	variant: string;
	variantId?: number;
	price: number;
	qty: number;
	grams?: number;
	sku?: string;
	prepaidDiscount?: number;
};
export type OrderMeta = {
	consent: boolean;
	fbp?: string;
	fbc?: string;
	eventSourceUrl?: string;
};
export type OrderPayload = {
	checkoutId?: string;
	name: string;
	phone: string;
	email?: string;
	address: string;
	landmark?: string;
	pincode: string;
	city: string;
	state: string;
	items: OrderItem[];
	paymentMethod: 'cod' | 'online_requested';
	offerCode?: 'camera-exit-50';
	browserId?: string;
	utm?: Record<string, string | undefined>;
	meta?: OrderMeta;
};

export function isNonEmptyString(v: unknown): v is string {
	return typeof v === 'string' && v.trim().length > 0;
}

/** Validate + normalize an incoming order body. Returns the payload or an error string. */
export async function validateOrderPayload(body: unknown): Promise<{ payload: OrderPayload } | { error: string }> {
	if (!body || typeof body !== 'object') return { error: 'Invalid request body.' };
	const p = body as Partial<OrderPayload>;
	if (!isNonEmptyString(p.name)) return { error: 'Name is required.' };
	if (!isNonEmptyString(p.phone) || !/^\d{10}$/.test(p.phone.trim())) return { error: 'A valid 10-digit mobile number is required.' };
	if (isNonEmptyString(p.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email.trim())) return { error: 'A valid email address is required.' };
	if (!isNonEmptyString(p.address)) return { error: 'Address is required.' };
	if (!isNonEmptyString(p.pincode) || !/^\d{6}$/.test(p.pincode.trim())) return { error: 'A valid 6-digit PIN code is required.' };
	if (!isNonEmptyString(p.city)) return { error: 'City is required.' };
	if (!isNonEmptyString(p.state)) return { error: 'State is required.' };
	// Authoritative serviceability gate. Checkout shows the same message, but a
	// request can reach this endpoint without ever loading that form.
	if (isBlockedDestination(p.pincode, p.state)) return { error: BLOCKED_DESTINATION_MESSAGE };
	if (!Array.isArray(p.items) || p.items.length === 0) return { error: 'At least one item is required.' };
	if (p.paymentMethod !== 'cod' && p.paymentMethod !== 'online_requested') return { error: 'Invalid payment method.' };

	const catalog = await getCatalog() as Product[];
	const items: OrderItem[] = [];
	for (const raw of p.items) {
		const it = raw as OrderItem;
		if (
			!it || typeof it !== 'object' || !isNonEmptyString(it.slug) || !isNonEmptyString(it.title) ||
			typeof it.price !== 'number' || !Number.isFinite(it.price) || it.price < 0 ||
			typeof it.qty !== 'number' || !Number.isInteger(it.qty) || it.qty < 1
		) {
			return { error: 'Invalid item in order.' };
		}
		const product = catalog.find((entry) => entry.slug === it.slug.trim());
		if (!product) return { error: 'Product is no longer available.' };
		const variant =
			product.variants.find((entry) => Number(entry.id) === Number(it.variantId)) ||
			product.variants.find((entry) => entry.title === it.variant) ||
			product.variants[0];
		if (!variant || !variant.available) return { error: 'Selected option is no longer available.' };
		items.push({
			slug: product.slug,
			title: product.title,
			variant: variant.title,
			variantId: variant.id,
			price: variant.price,
			qty: it.qty,
			grams: variant.grams,
			sku: variant.sku,
			prepaidDiscount: variant.prepaidDiscount,
		});
	}
	if (p.offerCode && (p.offerCode !== 'camera-exit-50' || items[0]?.slug !== 'car-camera-lens-protector-4pcs')) {
		return { error: 'This offer is not valid for the selected product.' };
	}

	return {
		payload: {
			checkoutId: isNonEmptyString(p.checkoutId) && /^jvco:[A-Za-z0-9:._-]{12,180}$/.test(p.checkoutId.trim()) ? p.checkoutId.trim() : undefined,
			name: p.name.trim(), phone: p.phone.trim(),
			email: isNonEmptyString(p.email) ? p.email.trim().toLowerCase().slice(0, 254) : '',
			address: p.address.trim(),
			landmark: isNonEmptyString(p.landmark) ? p.landmark.trim() : '',
			pincode: p.pincode.trim(), city: p.city.trim(), state: p.state.trim(),
			items, paymentMethod: p.paymentMethod,
			offerCode: p.offerCode === 'camera-exit-50' ? p.offerCode : undefined,
			browserId: isNonEmptyString(p.browserId) ? p.browserId.trim().slice(0, 64) : undefined,
			utm: p.utm && typeof p.utm === 'object' ? (p.utm as Record<string, string | undefined>) : undefined,
			meta:
				p.meta && typeof p.meta === 'object'
					? {
							consent: p.meta.consent === true,
							fbp: isNonEmptyString(p.meta.fbp) ? p.meta.fbp.trim().slice(0, 255) : undefined,
							fbc: isNonEmptyString(p.meta.fbc) ? p.meta.fbc.trim().slice(0, 350) : undefined,
							eventSourceUrl: isNonEmptyString(p.meta.eventSourceUrl) ? p.meta.eventSourceUrl.trim().slice(0, 1000) : undefined,
						}
					: undefined,
		},
	};
}

export function prepaidDiscountForItems(items: OrderItem[]): number {
	const configured = Number(items[0]?.prepaidDiscount);
	if (Number.isFinite(configured) && configured >= 0) return configured;
	return items[0]?.slug === 'car-camera-lens-protector-4pcs' ? 50 : 100;
}

/** Server-authoritative total; client-submitted prices and offer amounts are never trusted. */
export function computeOrderTotal(payload: OrderPayload): number {
	const subtotal = payload.items.reduce((sum, item) => sum + item.price * item.qty, 0);
	const prepaidDiscount = payload.paymentMethod === 'online_requested' ? prepaidDiscountForItems(payload.items) : 0;
	const exitDiscount = payload.offerCode === 'camera-exit-50' && payload.items[0]?.slug === 'car-camera-lens-protector-4pcs' ? 50 : 0;
	return Math.max(subtotal - prepaidDiscount - exitDiscount, 0);
}

function safeEventSourceUrl(value: string | undefined): string {
	try {
		const url = new URL(value || '');
		if (url.hostname === 'jalveda.store' || url.hostname === 'www.jalveda.store' || url.hostname === 'localhost') return url.toString();
	} catch {
		/* use verified storefront origin */
	}
	return 'https://jalveda.store/';
}

async function nextOrderNumber(db: D1Database): Promise<string> {
	const row = await db.prepare(`UPDATE counters SET value = value + 1 WHERE name = 'order' RETURNING value`).first<{ value: number }>();
	const n = row?.value ?? Date.now();
	return 'JS' + String(n).padStart(5, '0');
}

function newTrackingToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type CreateOpts = {
	ip?: string | null;
	userAgent?: string | null;
	paymentStatus: 'pending' | 'paid';
	pushNimbus: boolean;
	paymentProvider?: 'payu' | 'cashfree';
	paymentReference?: string;
	paymentGatewayId?: string;
	/** Stable gateway-scoped Purchase ID used across outage and D1 replay. */
	purchaseEventId?: string;
	/** Legacy PayU callbacks remain recoverable, but no new checkout uses them. */
	payuTxnId?: string;
};

async function findCodDuplicate(
	db: D1Database,
	phone: string,
	browserId: string | null,
	ip: string | null,
): Promise<{ order_number: string; meta_tracking_token: string | null; reason: CodDuplicateReason } | null> {
	const checks: Array<{ reason: CodDuplicateReason; column: 'phone' | 'browser_id' | 'ip'; value: string; window: string }> = [
		{ reason: 'phone', column: 'phone', value: phone, window: COD_DUPLICATE_WINDOWS.phone },
	];
	if (browserId) checks.push({ reason: 'browser', column: 'browser_id', value: browserId, window: COD_DUPLICATE_WINDOWS.browser });
	// The store policy allows one COD order per identity in a rolling month,
	// regardless of which product or alias URL the customer used.
	if (ip) checks.push({ reason: 'ip', column: 'ip', value: ip, window: COD_DUPLICATE_WINDOWS.ip });

	for (const check of checks) {
		const duplicate = await withD1Retry(() => db.prepare(codDuplicateLookupSql(check.column)).bind(check.value, check.window)
			.first<{ order_number: string; meta_tracking_token: string | null }>());
		if (duplicate) return { ...duplicate, reason: check.reason };
	}
	return null;
}

async function insertedOrder(db: D1Database, orderNumber: string): Promise<{ order_number: string } | null> {
	return withD1Retry(() => db.prepare('SELECT order_number FROM orders WHERE order_number=? LIMIT 1')
		.bind(orderNumber).first<{ order_number: string }>());
}

/**
 * Creates a real order row. Used for COD (at checkout) and for online orders
 * ONLY after payment is confirmed by the configured gateway. Handles the COD
 * duplicate guard, customer upsert, sequential JS##### number, abandoned-cart
 * clearing, and (optionally) the Nimbus push.
 */
export async function createOrder(payload: OrderPayload, opts: CreateOpts): Promise<{ orderNumber: string; trackingToken?: string; duplicate?: boolean; duplicateReason?: CodDuplicateReason }> {
	const db = env.DB;
	const { name, phone, address, pincode, city, state, items, paymentMethod } = payload;
	const email = payload.email || '';
	const landmark = payload.landmark || '';
	const primarySlug = items[0].slug;
	const browserId = payload.browserId || null;
	const ip = opts.ip || null;
	const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
	const total = computeOrderTotal(payload);

	const utm = payload.utm || {};
	const g = (k: string) => (isNonEmptyString(utm[k]) ? utm[k]! : null);
	const legacyPayuTxnId = opts.payuTxnId || null;
	const paymentProvider = opts.paymentProvider || (legacyPayuTxnId ? 'payu' : null);
	const paymentReference = opts.paymentReference || legacyPayuTxnId;
	const paymentGatewayId = opts.paymentGatewayId || null;

	// COD-only duplicate guard. Prepaid attempts deliberately bypass every one of
	// these identity checks; only an identical provider reference is idempotent.
	if (paymentMethod === 'cod') {
		const dup = await findCodDuplicate(db, phone, browserId, ip);
		if (dup) return { orderNumber: dup.order_number, trackingToken: dup.meta_tracking_token || undefined, duplicate: true, duplicateReason: dup.reason };
	}

	const customerId = await withD1Retry(async () => {
		const ex = await db.prepare('SELECT id FROM customers WHERE phone = ?').bind(phone).first<{ id: number }>();
		if (ex) {
			await db.prepare(`UPDATE customers SET name=?, email=?, address=?, landmark=?, pincode=?, city=?, state=?, updated_at=datetime('now') WHERE id=?`)
				.bind(name, email || null, address, landmark || null, pincode, city, state, ex.id).run();
			return ex.id;
		}
		const ins = await db.prepare(`INSERT INTO customers (phone,email,name,address,landmark,pincode,city,state) VALUES (?,?,?,?,?,?,?,?) RETURNING id`)
			.bind(phone, email || null, name, address, landmark || null, pincode, city, state).first<{ id: number }>();
		if (!ins) throw new Error('Failed to create customer.');
		return ins.id;
	});

	const orderNumber = await withD1Retry(() => nextOrderNumber(db));
	const trackingToken = newTrackingToken();
	const orderValues = [
		orderNumber, customerId, name, phone, email || null, address, landmark || null, pincode, city, state,
		JSON.stringify(items), subtotal, total, paymentMethod, opts.paymentStatus, legacyPayuTxnId,
		paymentProvider, paymentReference, paymentGatewayId,
		g('utm_source'), g('utm_medium'), g('utm_campaign'), g('utm_content'), g('utm_term'), g('fbclid'),
		opts.userAgent || null, primarySlug, browserId, ip, trackingToken,
	];

	if (paymentMethod === 'cod') {
		// This check is intentionally part of the INSERT statement. D1 executes
		// the read and conditional write atomically, so simultaneous taps cannot
		// both pass the guard even if both passed the earlier fast lookup.
		let inserted: { order_number: string } | null = null;
		try {
			inserted = await withD1Retry(() => db.prepare(
				`INSERT INTO orders (order_number,customer_id,name,phone,email,address,landmark,pincode,city,state,
				 items_json,subtotal,total,payment_method,payment_status,status,payu_txnid,payment_provider,payment_reference,payment_gateway_id,
				 utm_source,utm_medium,utm_campaign,utm_content,utm_term,fbclid,user_agent,primary_slug,browser_id,ip,meta_tracking_token)
				 SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'new',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
				 ${COD_ATOMIC_INSERT_GUARD_SQL}
				 RETURNING order_number`
			).bind(...orderValues, ...codAtomicGuardBindings(phone, browserId, ip))
				.first<{ order_number: string }>());
		} catch (error) {
			// A D1 response can fail after committing. Recover that exact order
			// number so the customer never sees a false failure or taps twice.
			if (!isTransientD1Error(error)) throw error;
			inserted = await insertedOrder(db, orderNumber);
			if (!inserted) throw error;
		}
		if (!inserted) {
			const dup = await findCodDuplicate(db, phone, browserId, ip);
			if (dup) return { orderNumber: dup.order_number, trackingToken: dup.meta_tracking_token || undefined, duplicate: true, duplicateReason: dup.reason };
			throw new Error('COD duplicate guard rejected the order without an existing match.');
		}
	} else {
		try {
			await withD1Retry(() => db.prepare(
				`INSERT INTO orders (order_number,customer_id,name,phone,email,address,landmark,pincode,city,state,
				 items_json,subtotal,total,payment_method,payment_status,status,payu_txnid,payment_provider,payment_reference,payment_gateway_id,
				 utm_source,utm_medium,utm_campaign,utm_content,utm_term,fbclid,user_agent,primary_slug,browser_id,ip,meta_tracking_token)
				 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'new',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
			).bind(...orderValues).run()
			);
		} catch (error) {
			if (!isTransientD1Error(error) || !(await insertedOrder(db, orderNumber))) throw error;
		}
	}

	// The purchase stage is authoritative: this runs only after the durable order
	// insert (and, for prepaid, only after a server-verified gateway success).
	// Funnel analytics must never be able to block a valid customer order.
	if (payload.checkoutId) {
		try {
			await db.prepare(
				`INSERT INTO checkout_form_funnels
				 (checkout_id,browser_id,slug,product_title,variant_id,payment_mode,utm_source,utm_campaign,user_agent,opened_at,filled_at,purchased_at,order_number,updated_at)
				 VALUES (?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'),datetime('now'),?,datetime('now'))
				 ON CONFLICT(checkout_id) DO UPDATE SET
				   browser_id=COALESCE(NULLIF(excluded.browser_id,''),checkout_form_funnels.browser_id),
				   slug=excluded.slug,
				   product_title=COALESCE(NULLIF(excluded.product_title,''),checkout_form_funnels.product_title),
				   variant_id=COALESCE(NULLIF(excluded.variant_id,''),checkout_form_funnels.variant_id),
				   payment_mode=excluded.payment_mode,
				   utm_source=COALESCE(NULLIF(excluded.utm_source,''),checkout_form_funnels.utm_source),
				   utm_campaign=COALESCE(NULLIF(excluded.utm_campaign,''),checkout_form_funnels.utm_campaign),
				   user_agent=COALESCE(NULLIF(excluded.user_agent,''),checkout_form_funnels.user_agent),
				   opened_at=COALESCE(checkout_form_funnels.opened_at,excluded.opened_at),
				   filled_at=COALESCE(checkout_form_funnels.filled_at,excluded.filled_at),
				   purchased_at=COALESCE(checkout_form_funnels.purchased_at,excluded.purchased_at),
				   order_number=COALESCE(checkout_form_funnels.order_number,excluded.order_number),
				   updated_at=datetime('now')`
			)
				.bind(
					payload.checkoutId,
					browserId,
					primarySlug,
					items[0].title,
					String(items[0].variantId || ''),
					paymentMethod === 'cod' ? 'cod' : 'prepaid',
					g('utm_source'),
					g('utm_campaign'),
					opts.userAgent || null,
					orderNumber,
				)
				.run();
		} catch (error) {
			console.error('[orders] checkout funnel Purchase recording failed', error);
		}
	}

	try {
		const recoveredMode = paymentMethod === 'cod' ? 'cod' : 'prepaid';
		await db.prepare(
			`UPDATE abandoned_checkouts SET recovered=1, updated_at=datetime('now')
			 WHERE phone=? AND checkout_mode IN (?, 'unknown') AND recovered=0`
		).bind(phone, recoveredMode).run();
	} catch (e) {
		/* optional */
	}

	// Purchase is emitted only after the durable order row exists (and, for
	// prepaid orders, only after a server-verified gateway success). A Meta outage
	// is isolated from checkout; the durable outbox records failures for retry.
	if (payload.meta?.consent) {
		try {
			await sendDurableMetaEvent({
				eventName: 'Purchase',
				eventId: opts.purchaseEventId || `jalveda:purchase:${orderNumber}`,
				eventSourceUrl: safeEventSourceUrl(payload.meta.eventSourceUrl),
				customData: {
					value: total,
					currency: 'INR',
					content_type: 'product',
					content_ids: items.map((item) => String(item.variantId || item.slug)),
					contents: items.map((item) => ({ id: String(item.variantId || item.slug), quantity: item.qty, item_price: item.price })),
					num_items: items.reduce((sum, item) => sum + item.qty, 0),
					order_id: opts.paymentProvider === 'cashfree' && opts.paymentReference ? opts.paymentReference : orderNumber,
					payment_method: paymentMethod === 'cod' ? 'cod' : 'prepaid',
					event_source: 'jalveda_storefront',
				},
				identity: {
					phone,
					name,
					city,
					state,
					pincode,
					browserId: payload.browserId,
					fbp: payload.meta.fbp,
					fbc: payload.meta.fbc,
					clientIpAddress: ip,
					clientUserAgent: opts.userAgent,
				},
			});
		} catch (error) {
			console.error('[orders] Meta Purchase delivery failed', error);
		}
	}

	if (opts.pushNimbus) {
		try {
			const np = await pushOrderToNimbus({ orderNumber, name, phone, address, landmark, pincode, city, state, paymentMethod, total, items });
			await db.prepare(
				`UPDATE orders
				    SET nimbus_status=?, nimbus_id=?, nimbus_awb=?, nimbus_error=?,
				        nimbus_account_id=COALESCE(?,nimbus_account_id)
				  WHERE order_number=?`
			).bind(
				np.ok ? 'pushed' : 'failed',
				np.orderId || np.id || null,
				np.awb || null,
				np.ok ? null : np.error || 'unknown',
				np.accountId || null,
				orderNumber,
			).run();
		} catch (e) {
			console.error('[orders] nimbus push failed', e);
			try {
				await db.prepare(`UPDATE orders SET nimbus_status='failed', nimbus_error=? WHERE order_number=?`)
					.bind(e instanceof Error ? e.message.slice(0, 500) : 'Nimbus push exception', orderNumber).run();
			} catch { /* order remains valid even if status recording fails */ }
		}
	}

	return { orderNumber, trackingToken };
}
