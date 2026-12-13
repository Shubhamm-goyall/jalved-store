import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';
import { verifySession } from './lib/auth';
import { canAccessPath, resourceForPath } from './lib/permissions';
import { studioPath, studioRelativePath } from './lib/base';

const PUBLIC_PATHS = new Set(['/login', '/login/', '/api/session', '/api/session/', '/health', '/health/']);

function secure(response: Response): Response {
	response.headers.set('Cache-Control', 'private, no-store, max-age=0');
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'same-origin');
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	response.headers.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob: https://jalveda.store https://jalvedstore.in; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
	return response;
}

export const onRequest = defineMiddleware(async (context, next) => {
	const pathname = studioRelativePath(context.url.pathname);
	const isPublic = PUBLIC_PATHS.has(pathname) || pathname === '/favicon.svg' || pathname.startsWith('/_astro/') || pathname.startsWith('/scripts/');
	if (isPublic) return secure(await next());
	const session = await verifySession(context.request, env);
	if (!session) {
		const target = pathname + context.url.search;
		return secure(context.redirect(studioPath(`/login?next=${encodeURIComponent(target)}`), 303));
	}
	context.locals.studioSession = session;
	if (pathname !== '/forbidden' && pathname !== '/forbidden/' && !canAccessPath(session.role, pathname)) {
		return secure(context.redirect(studioPath(`/forbidden?resource=${encodeURIComponent(resourceForPath(pathname))}`), 303));
	}
	const requestId = crypto.randomUUID();
	const startedAt = Date.now();
	let response: Response;
	try {
		response = await next();
	} catch (error) {
		console.error(JSON.stringify({
			event: 'studio_read_failure', requestId, resource: resourceForPath(pathname), role: session.role,
			durationMs: Date.now() - startedAt,
			error: error instanceof Error ? error.message.slice(0, 300) : 'unknown_error',
		}));
		throw error;
	}
	const durationMs = Date.now() - startedAt;
	console.info(JSON.stringify({ event: 'studio_read', requestId, resource: resourceForPath(pathname), role: session.role, status: response.status, durationMs }));
	response.headers.set('X-Request-ID', requestId);
	response.headers.set('Server-Timing', `studio;dur=${durationMs}`);
	return secure(response);
});
