import type { APIRoute } from 'astro';
import { sourceDb } from '../lib/source';

export const GET: APIRoute = async () => {
	const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
	try {
		const row = await sourceDb().first<{ ok: number }>('SELECT 1 ok');
		if (row?.ok !== 1) throw new Error('D1 health result was invalid.');
		return Response.json({ ok: true, service: 'jalved-admin-studio', database: 'live', access: 'read_only' }, { status: 200, headers });
	} catch {
		return Response.json({ ok: false, service: 'jalved-admin-studio', database: 'unavailable', access: 'read_only' }, { status: 503, headers: { ...headers, 'Retry-After': '1' } });
	}
};
