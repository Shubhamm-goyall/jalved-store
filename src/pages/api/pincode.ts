import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { pickNominatimLocation, type NominatimPlace } from '../../lib/pincode';

export const prerender = false;

type PinRow = { city: string; state: string; updated_at: string };
type PincodeRuntimeEnv = typeof env & {
	PINCODE_THROTTLE?: DurableObjectNamespace;
	ORDER_OUTAGE_LEDGER?: KVNamespace;
};
type PincodeCacheRecord = PinRow & { cached_at_ms: number };
const typedEnv = env as PincodeRuntimeEnv;
const PINCODE_KV_TTL_SECONDS = 180 * 24 * 60 * 60;
const responseHeaders = (cache: string) => ({
	'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
	'X-Pincode-Cache': cache,
});

async function acquireNominatimLease(): Promise<boolean> {
	try {
		if (!typedEnv.PINCODE_THROTTLE) return false;
		const id = typedEnv.PINCODE_THROTTLE.idFromName('nominatim-global');
		const response = await typedEnv.PINCODE_THROTTLE.get(id).fetch('https://pincode-throttle.internal/lease');
		const lease = await response.json() as { ok?: boolean; waitMs?: number };
		if (!response.ok || !lease.ok) return false;
		const waitMs = Math.max(0, Math.min(4500, Number(lease.waitMs) || 0));
		if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
		return true;
	} catch {
		// Never risk violating the provider's application-wide rate limit.
		return false;
	}
}

async function readKvPincode(pin: string): Promise<PincodeCacheRecord | null> {
	try { return await typedEnv.ORDER_OUTAGE_LEDGER?.get<PincodeCacheRecord>(`pincode:v1:${pin}`, 'json') || null; }
	catch { return null; }
}

async function writeKvPincode(pin: string, city: string, state: string): Promise<void> {
	try {
		await typedEnv.ORDER_OUTAGE_LEDGER?.put(`pincode:v1:${pin}`, JSON.stringify({
			city,
			state,
			updated_at: new Date().toISOString(),
			cached_at_ms: Date.now(),
		} satisfies PincodeCacheRecord), { expirationTtl: PINCODE_KV_TTL_SECONDS });
	} catch { /* D1 or the next upstream lookup can refill this optimization */ }
}

// The upstream API is PIN-specific rather than a bulk directory endpoint.
// Fresh lookups are cached durably in D1; stale data is used only if the
// upstream service is temporarily unavailable.
export const GET: APIRoute = async ({ request }) => {
	const pin = (new URL(request.url).searchParams.get('pin') || '').trim();
	if (!/^\d{6}$/.test(pin)) return Response.json({ ok: false, error: 'Invalid PIN' }, { status: 400 });

	let stale: PinRow | null = null;
	let kvStale: PincodeCacheRecord | null = null;
	try {
		stale = await env.DB.prepare('SELECT city,state,updated_at FROM pincodes WHERE pin=?').bind(pin).first<PinRow>();
		const updatedAt = stale?.updated_at ? Date.parse(`${stale.updated_at.replace(' ', 'T')}Z`) : 0;
		if (stale && updatedAt >= Date.now() - 90 * 86400_000) {
			return Response.json({ ok: true, city: stale.city, state: stale.state, cached: true, source: 'nominatim' }, { headers: responseHeaders('HIT') });
		}
	} catch { /* D1 cache is an optimization */ }

	// The independent cache keeps auto-fill available while D1 is completely
	// unavailable and also avoids duplicate public API calls after an outage.
	kvStale = await readKvPincode(pin);
	if (kvStale && kvStale.cached_at_ms >= Date.now() - 90 * 86400_000) {
		return Response.json({ ok: true, city: kvStale.city, state: kvStale.state, cached: true, source: 'nominatim' }, { headers: responseHeaders('KV-HIT') });
	}

	if (!(await acquireNominatimLease())) {
		if (stale) return Response.json({ ok: true, city: stale.city, state: stale.state, cached: true, stale: true, source: 'nominatim' }, { headers: responseHeaders('STALE') });
		if (kvStale) return Response.json({ ok: true, city: kvStale.city, state: kvStale.state, cached: true, stale: true, source: 'nominatim' }, { headers: responseHeaders('KV-STALE') });
		return Response.json({ ok: false, error: 'Lookup busy', retry: true }, {
			status: 429,
			headers: { 'Cache-Control': 'no-store', 'Retry-After': '1' },
		});
	}

	try {
		const url = new URL('https://nominatim.openstreetmap.org/search');
		url.searchParams.set('postalcode', pin);
		url.searchParams.set('countrycodes', 'in');
		url.searchParams.set('format', 'jsonv2');
		url.searchParams.set('addressdetails', '1');
		url.searchParams.set('limit', '5');
		url.searchParams.set('layer', 'address');
		const upstream = await fetch(url, {
			headers: {
				Accept: 'application/json',
				'Accept-Language': 'en-IN,en;q=0.9',
				'User-Agent': 'JalVedStore/1.0 (+https://jalveda.store; contact: support@jalvedstore.in)',
			},
			signal: AbortSignal.timeout(4500),
		});
		if (!upstream.ok) throw new Error(`Nominatim HTTP ${upstream.status}`);
		const data = await upstream.json() as NominatimPlace[];
		const location = pickNominatimLocation(Array.isArray(data) ? data : [], pin);
		if (!location) return Response.json({ ok: false, error: 'PIN not found' }, { status: 404, headers: responseHeaders('MISS') });
		const { city, state } = location;

		try {
			await env.DB.prepare(
				`INSERT INTO pincodes (pin,city,state,updated_at) VALUES (?,?,?,datetime('now'))
				 ON CONFLICT(pin) DO UPDATE SET city=excluded.city,state=excluded.state,updated_at=datetime('now')`
			).bind(pin, city, state).run();
		} catch { /* lookup still succeeds if caching fails */ }
		await writeKvPincode(pin, city, state);
		return Response.json({ ok: true, city, state, cached: false, source: 'nominatim' }, { headers: responseHeaders('MISS') });
	} catch (error) {
		console.error('[api/pincode] lookup failed', error);
		if (stale) return Response.json({ ok: true, city: stale.city, state: stale.state, cached: true, stale: true, source: 'nominatim' }, { headers: responseHeaders('STALE') });
		if (kvStale) return Response.json({ ok: true, city: kvStale.city, state: kvStale.state, cached: true, stale: true, source: 'nominatim' }, { headers: responseHeaders('KV-STALE') });
		return Response.json({ ok: false, error: 'Lookup failed' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
	}
};
