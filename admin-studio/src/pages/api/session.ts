import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { issueSession, matchStudioCredential, resolveStudioSecrets, sessionCookie } from '../../lib/auth';
import { canAccessPath, defaultPathForRole } from '../../lib/permissions';
import { studioPath, studioRelativePath } from '../../lib/base';

export const POST: APIRoute = async ({ request, redirect }) => {
	const url = new URL(request.url);
	const secrets = resolveStudioSecrets(env, url);
	if (!secrets) return new Response('Admin Studio authentication is not configured.', { status: 503 });
	const form = await request.formData();
	const username = String(form.get('username') || '');
	const password = String(form.get('password') || '');
	const remember = form.get('remember') === 'yes';
	const requested = studioRelativePath(String(form.get('next') || '/'));
	const safeNext = requested.startsWith('/') && !requested.startsWith('//') ? requested : '/';
	const matched = await matchStudioCredential(username, password, secrets);
	if (!matched) return redirect(studioPath(`/login?error=invalid&next=${encodeURIComponent(safeNext)}`), 303);
	const next = canAccessPath(matched.role, safeNext) ? safeNext : defaultPathForRole(matched.role);
	const session = await issueSession(secrets.sessionSecret, matched.role, matched.subject, remember);
	return new Response(null, {
		status: 303,
		headers: {
			Location: studioPath(next),
			'Set-Cookie': sessionCookie(session, url.protocol === 'https:', remember),
			'Cache-Control': 'no-store',
		},
	});
};
