import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getProductBySlug } from '../../../lib/catalog';
import { sendMetaEvent } from '../../../lib/meta';

export const prerender = false;

const transparentGif = new Uint8Array([
	71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0, 0, 0, 0,
	255, 255, 255, 33, 249, 4, 1, 0, 0, 0, 0, 44, 0, 0, 0, 0,
	1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59,
]);

function cookie(request: Request, name: string): string {
	for (const part of (request.headers.get('cookie') || '').split(';')) {
		const index = part.indexOf('=');
		if (index !== -1 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
	}
	return '';
}

function newFbp(): string {
	const random = crypto.getRandomValues(new Uint32Array(2));
	return `fb.1.${Date.now()}.${random[0]}${random[1]}`;
}

function gifResponse(fbp?: string): Response {
	const headers = new Headers({
		'Content-Type': 'image/gif',
		'Cache-Control': 'private, no-store, max-age=0',
		'Content-Length': String(transparentGif.byteLength),
	});
	if (fbp) headers.set('Set-Cookie', `_fbp=${encodeURIComponent(fbp)}; Max-Age=7776000; Path=/; SameSite=Lax; Secure`);
	return new Response(transparentGif, { status: 200, headers });
}

function isAutomatedUserAgent(userAgent: string): boolean {
	return /bot|crawler|spider|slurp|bingpreview|facebookexternalhit|whatsapp|headless|lighthouse|pagespeed|uptimerobot/i.test(userAgent);
}

export const GET: APIRoute = async ({ request }) => {
	const url = new URL(request.url);
	const eventName = url.searchParams.get('event_name') || '';
	const path = url.searchParams.get('path') || '/';
	const slug = url.searchParams.get('slug') || '';
	const userAgent = request.headers.get('user-agent') || '';
	if (!['PageView', 'ViewContent'].includes(eventName) || !path.startsWith('/') || path.startsWith('//') || isAutomatedUserAgent(userAgent)) {
		return gifResponse();
	}

	const product = eventName === 'ViewContent' ? await getProductBySlug(slug) : undefined;
	if (eventName === 'ViewContent' && !product) return gifResponse();
	const variant = product?.variants[0];
	const customData: Record<string, unknown> = { event_source: 'jalveda_storefront_noscript' };
	if (product && variant) {
		customData.value = variant.price;
		customData.currency = 'INR';
		customData.content_type = 'product';
		customData.content_name = product.title;
		customData.content_ids = [String(variant.id)];
		customData.contents = [{ id: String(variant.id), quantity: 1, item_price: variant.price }];
	}

	const existingFbp = cookie(request, '_fbp');
	const fbp = /^fb\.1\.\d{10,16}\.[A-Za-z0-9._-]{1,200}$/.test(existingFbp) ? existingFbp : newFbp();
	try {
		await sendMetaEvent({
			eventName,
			eventId: `jalveda:noscript:${eventName.toLowerCase()}:${crypto.randomUUID()}`,
			eventSourceUrl: new URL(path, url.origin).toString(),
			customData,
			identity: {
				fbp,
				clientIpAddress: request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for'),
				clientUserAgent: userAgent,
			},
		}, env);
	} catch (error) {
		console.error('[api/meta/noscript] delivery failed', error);
	}

	return gifResponse(existingFbp ? undefined : fbp);
};
