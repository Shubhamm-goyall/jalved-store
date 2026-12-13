import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isAuthed } from '../../../lib/admin-auth';

export const prerender = false;

// Saves the documented Nimbus API key and selected warehouse IDs into D1.
export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return new Response('Unauthorized', { status: 401 });

	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return new Response('Bad request', { status: 400 });
	}

	const set = async (key: string, value: string) => {
		await env.DB.prepare(
			`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
			 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
		).bind(key, value).run();
	};

	const str = (k: string) => {
		const v = form.get(k);
		return typeof v === 'string' ? v.trim() : '';
	};

	try {
		const apiKey = str('nimbus_api_key');
		const pickupWarehouseId = str('nimbus_pickup_warehouse_id');
		const rtoWarehouseId = str('nimbus_rto_warehouse_id');
		const webhookSecret = str('nimbus_webhook_secret');
		if (webhookSecret && (webhookSecret.length < 24 || webhookSecret.length > 128 || !/^[A-Za-z0-9._~-]+$/.test(webhookSecret))) {
			return new Response('Webhook secret must be 24–128 characters using letters, numbers, dot, underscore, tilde, or hyphen.', { status: 400 });
		}

		if (apiKey) await set('nimbus_api_key', apiKey);
		if (pickupWarehouseId) await set('nimbus_pickup_warehouse_id', pickupWarehouseId);
		if (rtoWarehouseId) await set('nimbus_rto_warehouse_id', rtoWarehouseId);
		else if (form.has('nimbus_rto_warehouse_id')) await env.DB.prepare(`DELETE FROM settings WHERE key='nimbus_rto_warehouse_id'`).run();
		if (webhookSecret) await set('nimbus_webhook_secret', webhookSecret);

		const origin = new URL(request.url).origin;
		return Response.redirect(new URL('/admin/?view=settings&saved=1', origin).toString(), 303);
	} catch (err) {
		console.error('[api/admin/settings] save failed', err);
		return new Response('Save failed', { status: 500 });
	}
};
