import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import { retryOneFailedMetaEvent, sendMetaEvent, type MetaIdentity } from '../../../lib/meta';

export const prerender = false;

const ALLOWED_EVENTS = new Set(['PageView', 'ViewContent', 'Search', 'AddToCart', 'InitiateCheckout', 'AddPaymentInfo']);
const RETRY_PROBE_SAMPLE = 32;

export function shouldProbeMetaRetry(eventId: string): boolean {
	let hash = 2166136261;
	for (let index = 0; index < eventId.length; index += 1) hash = Math.imul(hash ^ eventId.charCodeAt(index), 16777619);
	return (hash >>> 0) % RETRY_PROBE_SAMPLE === 0;
}

function text(value: unknown, max = 255): string {
	return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cookie(request: Request, name: string): string {
	const header = request.headers.get('cookie') || '';
	for (const part of header.split(';')) {
		const index = part.indexOf('=');
		if (index === -1) continue;
		if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
	}
	return '';
}

function sanitizeCustomData(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object') return {};
	const raw = value as Record<string, unknown>;
	const output: Record<string, unknown> = {};
	const stringKeys = ['currency', 'content_type', 'content_name', 'search_string', 'payment_method', 'order_id', 'event_source'];
	for (const key of stringKeys) {
		const v = text(raw[key], key === 'search_string' ? 200 : 255);
		if (v) output[key] = v;
	}
	if (typeof raw.value === 'number' && Number.isFinite(raw.value) && raw.value >= 0) output.value = raw.value;
	if (Array.isArray(raw.content_ids)) output.content_ids = raw.content_ids.slice(0, 20).map((id) => text(id, 100)).filter(Boolean);
	if (Array.isArray(raw.contents)) {
		output.contents = raw.contents.slice(0, 20).flatMap((entry) => {
			if (!entry || typeof entry !== 'object') return [];
			const item = entry as Record<string, unknown>;
			const id = text(item.id, 100);
			const quantity = typeof item.quantity === 'number' && Number.isInteger(item.quantity) && item.quantity > 0 ? item.quantity : 1;
			const itemPrice = typeof item.item_price === 'number' && Number.isFinite(item.item_price) && item.item_price >= 0 ? item.item_price : undefined;
			return id ? [{ id, quantity, ...(itemPrice === undefined ? {} : { item_price: itemPrice }) }] : [];
		});
	}
	return output;
}

export const POST: APIRoute = async ({ request }) => {
	const requestUrl = new URL(request.url);
	const origin = request.headers.get('origin');
	if (origin && origin !== requestUrl.origin) return Response.json({ ok: false }, { status: 403 });
	if (Number(request.headers.get('content-length') || 0) > 32_768) return Response.json({ ok: false }, { status: 413 });

	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return Response.json({ ok: false }, { status: 400 });
	}

	if (body.consent !== true) return new Response(null, { status: 204 });
	const eventName = text(body.event_name, 100);
	const eventId = text(body.event_id, 200);
	if (!ALLOWED_EVENTS.has(eventName) || !/^jalveda:[A-Za-z0-9:._-]{12,192}$/.test(eventId)) {
		return Response.json({ ok: false }, { status: 400 });
	}

	let eventSourceUrl = text(body.event_source_url, 1000);
	try {
		const source = new URL(eventSourceUrl);
		if (source.origin !== requestUrl.origin) eventSourceUrl = requestUrl.origin + '/';
	} catch {
		eventSourceUrl = requestUrl.origin + '/';
	}

	const rawIdentity = body.user_data && typeof body.user_data === 'object' ? (body.user_data as Record<string, unknown>) : {};
	const identity: MetaIdentity = {
		phone: text(rawIdentity.phone, 30),
		name: text(rawIdentity.name, 200),
		city: text(rawIdentity.city, 100),
		state: text(rawIdentity.state, 100),
		pincode: text(rawIdentity.pincode, 20),
		browserId: text(body.browser_id, 100),
		fbp: text(body.fbp, 255) || cookie(request, '_fbp'),
		fbc: text(body.fbc, 350) || cookie(request, '_fbc'),
		clientIpAddress: request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for'),
		clientUserAgent: request.headers.get('user-agent'),
	};

	try {
		const delivery = await sendMetaEvent(
			{
				eventName,
				eventId,
				eventSourceUrl,
				// Browser events are delivered immediately; use the trusted server
				// clock so a forged/stale timestamp cannot invalidate a Meta batch.
				eventTime: Math.floor(Date.now() / 1000),
				customData: sanitizeCustomData(body.custom_data),
				identity,
			},
			env
		);
		if (delivery.ok && shouldProbeMetaRetry(eventId)) {
			// A sampled opportunistic probe plus the hourly scheduled probe keeps
			// failed events recoverable without issuing a D1 query after every
			// successfully delivered browser event.
			try { waitUntil(retryOneFailedMetaEvent(env).catch(() => {})); } catch {}
		}
		// A non-2xx response keeps the browser's first-party outbox entry so it
		// can replay with the identical event ID, while D1 also holds a retry.
		return Response.json(
			{ ok: delivery.ok, configured: delivery.skipped !== 'not_configured' },
			{ status: delivery.ok ? 202 : delivery.skipped === 'not_configured' ? 202 : 503 },
		);
	} catch (error) {
		console.error('[api/meta/events] delivery failed', error);
		return Response.json({ ok: false }, { status: 202 });
	}
};
