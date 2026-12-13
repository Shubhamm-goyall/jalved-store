import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { resolveNimbusReferencesByAwb } from '../../../lib/nimbus';
import { resolveNimbusWebhookSecret } from '../../../lib/nimbus-webhook-config';
import {
	extractNimbusReferences,
	NIMBUS_WEBHOOK_MAX_BYTES,
	normalizeNimbusEventTime,
	normalizeNimbusStatus,
	shouldApplyNimbusStatus,
	safeEqual,
	verifyNimbusHmac,
	type NimbusFulfillmentStatus,
	type NimbusReferences,
} from '../../../lib/nimbus-webhook';

export const prerender = false;

type OrderRow = {
	id: number;
	order_number: string;
	fulfillment_status: NimbusFulfillmentStatus;
	nimbus_id: string | null;
	nimbus_awb: string | null;
	nimbus_event_at: string | null;
};

function readPayloadString(body: Record<string, unknown>, keys: string[]): string {
	for (const key of keys) {
		const direct = body[key];
		if (typeof direct === 'string' || typeof direct === 'number') {
			const value = String(direct).trim();
			if (value) return value;
		}
	}
	const nested = body.data;
	if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
		for (const key of keys) {
			const value = (nested as Record<string, unknown>)[key];
			if (typeof value === 'string' || typeof value === 'number') {
				const cleaned = String(value).trim();
				if (cleaned) return cleaned;
			}
		}
	}
	return '';
}

function mergeReferences(base: NimbusReferences, resolved: NimbusReferences): NimbusReferences {
	return {
		orderNumber: base.orderNumber || resolved.orderNumber,
		orderId: base.orderId || resolved.orderId || resolved.id,
		shipmentId: base.shipmentId || resolved.shipmentId,
		awb: base.awb || resolved.awb,
		id: base.id || resolved.id,
	};
}

async function findOrder(references: NimbusReferences, accountId?: string): Promise<OrderRow | null> {
	const select = `SELECT id,order_number,fulfillment_status,nimbus_id,nimbus_awb,nimbus_event_at FROM orders`;
	const accountGuard = accountId ? ` AND nimbus_account_id=?` : '';
	const find = <T>(sql: string, value: string) => accountId
		? env.DB.prepare(sql + accountGuard + ' LIMIT 1').bind(value, accountId).first<T>()
		: env.DB.prepare(sql + ' LIMIT 1').bind(value).first<T>();
	if (references.orderNumber) {
		const byOrder = await find<OrderRow>(`${select} WHERE order_number=?`, references.orderNumber);
		if (byOrder) return byOrder;
	}
	if (references.awb) {
		const byAwb = await find<OrderRow>(`${select} WHERE nimbus_awb=? AND nimbus_awb IS NOT NULL AND nimbus_awb<>''`, references.awb);
		if (byAwb) return byAwb;
	}
	// Legacy pushes may have stored an AWB/shipment reference in nimbus_id.
	for (const reference of new Set([references.orderId, references.shipmentId, references.awb].filter(Boolean) as string[])) {
		const byNimbusId = await find<OrderRow>(`${select} WHERE nimbus_id=? AND nimbus_id IS NOT NULL AND nimbus_id<>''`, reference);
		if (byNimbusId) return byNimbusId;
	}
	return null;
}

export async function handleNimbusWebhook(request: Request, accountId?: string): Promise<Response> {
	const contentLength = Number(request.headers.get('content-length') || '0');
	if (Number.isFinite(contentLength) && contentLength > NIMBUS_WEBHOOK_MAX_BYTES) {
		return Response.json({ ok: false, error: 'payload_too_large' }, { status: 413 });
	}

	const secret = await resolveNimbusWebhookSecret(accountId);
	if (!secret) return Response.json({ ok: false, error: 'webhook_not_configured' }, { status: 503 });

	let rawBody: ArrayBuffer;
	try {
		rawBody = await request.arrayBuffer();
	} catch {
		return Response.json({ ok: false, error: 'bad_body' }, { status: 400 });
	}
	if (rawBody.byteLength === 0 || rawBody.byteLength > NIMBUS_WEBHOOK_MAX_BYTES) {
		return Response.json({ ok: false, error: rawBody.byteLength ? 'payload_too_large' : 'bad_body' }, { status: rawBody.byteLength ? 413 : 400 });
	}

	// Accept either authentication scheme. HMAC is preferred, but NimbusPost is
	// still configured with the original `?key=<secret>` delivery URL, and when
	// this endpoint became HMAC-only every callback started returning 401 —
	// silently freezing fulfilment for every order placed afterwards. Both paths
	// prove possession of the same shared secret over TLS, so keeping the legacy
	// form working is what stops a dashboard change from stalling tracking again.
	const signature = request.headers.get('X-Hmac-SHA256');
	const signedOk = await verifyNimbusHmac(secret, rawBody, signature);
	const legacyKey = new URL(request.url).searchParams.get('key') || '';
	const legacyOk = !signature && legacyKey.length > 0 && safeEqual(legacyKey, secret);
	if (!signedOk && !legacyOk) {
		return Response.json({ ok: false, error: 'invalid_signature' }, { status: 401 });
	}

	let body: Record<string, unknown>;
	try {
		const parsed = JSON.parse(new TextDecoder().decode(rawBody));
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not_object');
		body = parsed as Record<string, unknown>;
	} catch {
		return Response.json({ ok: false, error: 'bad_json' }, { status: 400 });
	}

	const rawStatus = readPayloadString(body, ['status', 'current_status', 'shipment_status', 'order_status']);
	const status = normalizeNimbusStatus(rawStatus);
	let references = extractNimbusReferences(body);
	const eventTime = normalizeNimbusEventTime(readPayloadString(body, ['event_time', 'event_at', 'updated_at']));
	if (!references.awb || !status) {
		return Response.json({ ok: false, error: 'missing_fields' }, { status: 400 });
	}

	try {
		let order = await findOrder(references, accountId);
		// Manual Nimbus orders do not have an AWB when JalVed first creates them.
		// Resolve only the first unknown AWB; every later event uses the indexed link.
		if (!order && !references.orderNumber) {
			const resolved = await resolveNimbusReferencesByAwb(references.awb, accountId);
			references = mergeReferences(references, resolved);
			order = await findOrder(references, accountId);
		}

		// A valid notification is acknowledged even if Nimbus cannot yet resolve its
		// AWB. Future lifecycle events retry the lookup, while this response avoids
		// 50 failures automatically disabling the webhook.
		if (!order) {
			// Keep a tiny diagnostic sample without turning unmatched notifications
			// into a high-volume log stream.
			if (Math.random() < 0.01) console.warn('[nimbus-webhook] signed event was not matched', { awbSuffix: references.awb?.slice(-4) });
			return Response.json({ ok: true, matched: false, changed: false });
		}

		// Rebooked shipments: the BPO address-edit / stuck-AWB flows cancel the
		// original Nimbus order and recreate it under the SAME order number, so a
		// different AWB for a known order is a replacement journey — not noise.
		// A cancelled row that never linked an AWB is treated the same way: its
		// cancel belonged to a booking that never shipped, so a live event for
		// that order number is the replacement journey arriving.
		const isReplacementShipment = order.nimbus_awb
			? references.awb !== order.nimbus_awb
			: order.fulfillment_status === 'cancelled';
		if (isReplacementShipment) {
			if (status === 'cancelled') {
				// The replaced shipment's cancellation (often arrives late). The row
				// follows the newer journey; never let this kill the live shipment.
				// Trade-off: if the CURRENT shipment is cancelled before any of its
				// other events linked its AWB, this skips it — the historical
				// backfill action reconciles such stragglers.
				return Response.json({ ok: true, matched: true, changed: false, staleRebookCancel: true, status: order.fulfillment_status });
			}
			// Relink to the replacement and restart the journey — deliberately
			// allowed out of terminal states, because a prior 'cancelled' belongs
			// to the replaced AWB, not this one.
			const rebookOrderId = references.orderId || references.id || null;
			const rebookResult = await env.DB.prepare(
				`UPDATE orders SET fulfillment_status=?, fulfillment_updated_at=datetime('now'),
				 nimbus_awb=?, nimbus_id=COALESCE(?, nimbus_id), nimbus_event_at=?,
				 rebook_count=rebook_count+1 WHERE id=?`
			).bind(status, references.awb, rebookOrderId, eventTime, order.id).run();
			return Response.json({ ok: true, matched: true, changed: (rebookResult.meta?.changes || 0) > 0, rebooked: true, status });
		}

		const statusChanged = shouldApplyNimbusStatus(order.fulfillment_status, status, order.nimbus_event_at, eventTime);
		const awbChanged = !order.nimbus_awb && !!references.awb;
		const orderId = references.orderId || references.id || null;
		const idChanged = !order.nimbus_id && !!orderId;
		if (!statusChanged && !awbChanged && !idChanged) {
			return Response.json({ ok: true, matched: true, changed: false, status: order.fulfillment_status });
		}

		const assignments: string[] = [];
		const bindings: unknown[] = [];
		if (statusChanged) {
			assignments.push(`fulfillment_status=?`, `fulfillment_updated_at=datetime('now')`);
			bindings.push(status);
		}
		if (eventTime) {
			assignments.push(`nimbus_event_at=?`);
			bindings.push(eventTime);
		}
		// Indexed identifiers are written only on the first link. Later status
		// notifications never rewrite their index entries.
		if (awbChanged) {
			assignments.push(`nimbus_awb=?`);
			bindings.push(references.awb);
		}
		if (idChanged) {
			assignments.push(`nimbus_id=?`);
			bindings.push(orderId);
		}

		let updateSql = `UPDATE orders SET ${assignments.join(', ')} WHERE id=?`;
		bindings.push(order.id);
		if (statusChanged) {
			const incomingRank = ['delivered', 'cancelled', 'rto'].includes(status) ? 3 : status === 'in_transit' ? 2 : status === 'confirmed' ? 1 : 0;
			updateSql += ` AND fulfillment_status NOT IN ('delivered','cancelled','rto')
				AND ?>CASE fulfillment_status
				  WHEN 'pending' THEN 0 WHEN 'confirmed' THEN 1 WHEN 'in_transit' THEN 2
				  WHEN 'delivered' THEN 3 WHEN 'cancelled' THEN 3 WHEN 'rto' THEN 3 ELSE -1 END`;
			bindings.push(incomingRank);
		}
		const result = await env.DB.prepare(updateSql).bind(...bindings).run();

		const changed = (result.meta?.changes || 0) > 0;
		return Response.json({ ok: true, matched: true, changed, status: statusChanged ? status : order.fulfillment_status });
	} catch (error) {
		console.error('[nimbus-webhook] processing failed', error);
		return Response.json({ ok: false, error: 'processing_failed' }, { status: 500 });
	}
}

export const POST: APIRoute = async ({ request }) => handleNimbusWebhook(request);
export const GET: APIRoute = async () => Response.json(
	{ ok: false, error: 'method_not_allowed' },
	{ status: 405, headers: { Allow: 'POST' } },
);
