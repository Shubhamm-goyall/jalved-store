import { env } from 'cloudflare:workers';

export const ADMIN_COOKIE = 'jv_admin';

/** Admin shared-secret token. Set as a Worker secret (`ADMIN_TOKEN`) in production. */
export function getAdminToken(): string {
	const typedEnv = env as typeof env & { ADMIN_TOKEN?: string };
	return typedEnv.ADMIN_TOKEN || 'dev-token';
}

/** True if the request carries a valid admin cookie or ?token= query param. */
export function isAuthed(request: Request): boolean {
	const token = getAdminToken();
	const url = new URL(request.url);
	const queryToken = url.searchParams.get('token');
	if (queryToken && queryToken.trim() === token) return true;

	const cookieHeader = request.headers.get('cookie') || '';
	const cookies = Object.fromEntries(
		cookieHeader
			.split(';')
			.map((c) => c.trim())
			.filter(Boolean)
			.map((c) => {
				const idx = c.indexOf('=');
				return idx === -1 ? [c, ''] : [c.slice(0, idx), decodeURIComponent(c.slice(idx + 1))];
			})
	);
	return (cookies[ADMIN_COOKIE] || '').trim() === token;
}
