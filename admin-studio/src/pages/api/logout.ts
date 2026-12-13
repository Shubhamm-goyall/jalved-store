import type { APIRoute } from 'astro';
import { clearSessionCookie } from '../../lib/auth';
import { studioPath } from '../../lib/base';

export const POST: APIRoute = async ({ request }) => {
	const url = new URL(request.url);
	return new Response(null, {
		status: 303,
		headers: {
			Location: studioPath('/login'),
			'Set-Cookie': clearSessionCookie(url.protocol === 'https:'),
			'Cache-Control': 'no-store',
		},
	});
};
