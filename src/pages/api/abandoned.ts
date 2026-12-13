import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { clientIpFromRequest } from '../../lib/request';

export const prerender = false;

function ok(v: unknown): v is string {
	return typeof v === 'string' && v.trim().length > 0;
}

/**
 * Records an abandoned checkout (customer entered details but didn't order).
 * Upserted by phone + checkout intent; cleared only when that payment mode
 * completes an order.
 */
export const POST: APIRoute = async ({ request }) => {
	const contentLength = Number(request.headers.get('content-length') || 0);
	if (contentLength > 8192) return Response.json({ ok: false }, { status: 413 });
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return Response.json({ ok: false }, { status: 400 });
	}

	const phone = ok(body.phone) ? (body.phone as string).trim() : '';
	// Only meaningful if we at least have a full phone and some address.
	if (!/^\d{10}$/.test(phone) || !ok(body.address)) {
		return Response.json({ ok: false }, { status: 200 });
	}

	const str = (k: string) => (ok(body[k]) ? (body[k] as string).trim() : null);
	const price = typeof body.price === 'number' && Number.isFinite(body.price) ? body.price : null;
	const requestedMode = str('checkoutMode');
	const checkoutMode = requestedMode === 'cod' || requestedMode === 'prepaid' ? requestedMode : 'unknown';
	const browserId = str('browserId')?.slice(0, 64) || null;
	const ip = clientIpFromRequest(request);
	const userAgent = request.headers.get('user-agent')?.slice(0, 500) || null;

	try {
		await env.DB.prepare(
			`INSERT INTO abandoned_checkouts (phone, checkout_mode, browser_id, ip, user_agent, name, address, landmark, pincode, city, state, slug, product_title, variant_title, price, recovered, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'))
			 ON CONFLICT(phone,checkout_mode) DO UPDATE SET
			   browser_id=excluded.browser_id, ip=excluded.ip, user_agent=excluded.user_agent,
			   name=excluded.name, address=excluded.address, landmark=excluded.landmark,
			   pincode=excluded.pincode, city=excluded.city, state=excluded.state,
			   slug=excluded.slug, product_title=excluded.product_title, variant_title=excluded.variant_title,
			   price=excluded.price, recovered=0, updated_at=datetime('now')
			 WHERE abandoned_checkouts.recovered<>0
			    OR COALESCE(abandoned_checkouts.browser_id,'')<>COALESCE(excluded.browser_id,'')
			    OR COALESCE(abandoned_checkouts.ip,'')<>COALESCE(excluded.ip,'')
			    OR COALESCE(abandoned_checkouts.name,'')<>COALESCE(excluded.name,'')
			    OR COALESCE(abandoned_checkouts.address,'')<>COALESCE(excluded.address,'')
			    OR COALESCE(abandoned_checkouts.landmark,'')<>COALESCE(excluded.landmark,'')
			    OR COALESCE(abandoned_checkouts.pincode,'')<>COALESCE(excluded.pincode,'')
			    OR COALESCE(abandoned_checkouts.city,'')<>COALESCE(excluded.city,'')
			    OR COALESCE(abandoned_checkouts.state,'')<>COALESCE(excluded.state,'')
			    OR COALESCE(abandoned_checkouts.slug,'')<>COALESCE(excluded.slug,'')
			    OR COALESCE(abandoned_checkouts.variant_title,'')<>COALESCE(excluded.variant_title,'')
			    OR COALESCE(abandoned_checkouts.price,-1)<>COALESCE(excluded.price,-1)`
		)
			.bind(
				phone,
				checkoutMode,
				browserId,
				ip,
				userAgent,
				str('name'),
				str('address'),
				str('landmark'),
				str('pincode'),
				str('city'),
				str('state'),
				str('slug'),
				str('productTitle'),
				str('variantTitle'),
				price
			)
			.run();
		return Response.json({ ok: true });
	} catch (err) {
		console.error('[api/abandoned] failed', err);
		return Response.json({ ok: false }, { status: 500 });
	}
};
