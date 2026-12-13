import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isAuthed } from '../../../lib/admin-auth';
import { fetchNimbusWarehouses, resolveNimbusCreds } from '../../../lib/nimbus';

export const prerender = false;

// Validates the API key against the documented warehouse endpoint, saves it
// only after Nimbus accepts it, and returns the account warehouses.
export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return new Response('Unauthorized', { status: 401 });

	let form: FormData;
	try { form = await request.formData(); } catch { return Response.json({ ok: false, error: 'Bad request.' }, { status: 400 }); }
	const input = (key: string) => {
		const value = form.get(key);
		return typeof value === 'string' ? value.trim() : '';
	};

	const saved = await resolveNimbusCreds();
	const apiKey = input('nimbus_api_key') || saved.apiKey || '';
	if (!apiKey) return Response.json({ ok: false, error: 'Enter your NimbusPost API key.' }, { status: 400 });

	const result = await fetchNimbusWarehouses(apiKey);
	if (!result.ok) return Response.json(result, { status: 400 });

	const set = (key: string, value: string) => env.DB.prepare(
		`INSERT INTO settings (key,value,updated_at) VALUES (?,?,datetime('now'))
		 ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
	).bind(key, value).run();
	await set('nimbus_api_key', apiKey);

	return Response.json({ ok: true, warehouses: result.warehouses || [] });
};
