import type { APIRoute } from 'astro';
import { clearOwnerSessionCookie } from '../../../lib/owner-auth';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
	const url = new URL(request.url);
	return new Response(null, {
		status: 303,
		headers: {
			Location: '/owner/login/',
			'Set-Cookie': clearOwnerSessionCookie(url.protocol === 'https:'),
			'Cache-Control': 'no-store',
		},
	});
};
