import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';

export const prerender = false;

const CHECKOUT_ID = /^jvco:[A-Za-z0-9:._-]{12,180}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,119}$/;

function text(value: unknown, max: number): string {
	return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** Records only non-PII browser stages; Purchase is server-authoritative. */
export const POST: APIRoute = async ({ request }) => {
	if (Number(request.headers.get('content-length') || 0) > 4096) {
		return Response.json({ ok: false }, { status: 413 });
	}
	const requestUrl = new URL(request.url);
	const origin = request.headers.get('origin');
	if (origin && origin !== requestUrl.origin) return Response.json({ ok: false }, { status: 403 });

	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return Response.json({ ok: false }, { status: 400 });
	}

	const stage = body.stage === 'opened' || body.stage === 'filled' ? body.stage : '';
	const checkoutId = text(body.checkoutId, 190);
	const slug = text(body.slug, 120).toLowerCase();
	if (!stage || !CHECKOUT_ID.test(checkoutId) || !SLUG.test(slug)) {
		return Response.json({ ok: false }, { status: 400 });
	}
	const requestedMode = text(body.paymentMode, 20);
	const paymentMode = requestedMode === 'cod' || requestedMode === 'prepaid' ? requestedMode : 'unknown';

	try {
		await env.DB.prepare(
			`INSERT INTO checkout_form_funnels
			 (checkout_id,browser_id,slug,product_title,variant_id,payment_mode,utm_source,utm_campaign,user_agent,opened_at,filled_at,updated_at)
			 VALUES (?,?,?,?,?,?,?,?,?,CASE WHEN ?='opened' THEN datetime('now') END,CASE WHEN ?='filled' THEN datetime('now') END,datetime('now'))
			 ON CONFLICT(checkout_id) DO UPDATE SET
			   browser_id=COALESCE(NULLIF(excluded.browser_id,''),checkout_form_funnels.browser_id),
			   slug=excluded.slug,
			   product_title=COALESCE(NULLIF(excluded.product_title,''),checkout_form_funnels.product_title),
			   variant_id=COALESCE(NULLIF(excluded.variant_id,''),checkout_form_funnels.variant_id),
			   payment_mode=CASE WHEN excluded.payment_mode<>'unknown' THEN excluded.payment_mode ELSE checkout_form_funnels.payment_mode END,
			   utm_source=COALESCE(NULLIF(excluded.utm_source,''),checkout_form_funnels.utm_source),
			   utm_campaign=COALESCE(NULLIF(excluded.utm_campaign,''),checkout_form_funnels.utm_campaign),
			   user_agent=COALESCE(NULLIF(excluded.user_agent,''),checkout_form_funnels.user_agent),
			   opened_at=COALESCE(checkout_form_funnels.opened_at,excluded.opened_at),
			   filled_at=COALESCE(checkout_form_funnels.filled_at,excluded.filled_at),
			   updated_at=datetime('now')`
		)
			.bind(
				checkoutId,
				text(body.browserId, 64) || null,
				slug,
				text(body.productTitle, 200) || null,
				text(body.variantId, 100) || null,
				paymentMode,
				text(body.utmSource, 120) || null,
				text(body.utmCampaign, 200) || null,
				(request.headers.get('user-agent') || '').slice(0, 500) || null,
				stage,
				stage,
			)
			.run();
		return Response.json({ ok: true }, { status: 202 });
	} catch (error) {
		console.error('[api/checkout-funnel] failed', error);
		return Response.json({ ok: false }, { status: 202 });
	}
};
