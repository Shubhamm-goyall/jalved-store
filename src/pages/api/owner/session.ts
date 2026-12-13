import type { APIRoute } from 'astro';
import {
	issueOwnerSession,
	ownerCredentialsMatch,
	ownerSessionCookie,
	resolveOwnerSecrets,
} from '../../../lib/owner-auth';

export const prerender = false;

export const POST: APIRoute = async ({ request, redirect }) => {
	const url = new URL(request.url);
	const secrets = resolveOwnerSecrets(url);
	if (!secrets) return new Response('Owner Panel authentication is not configured.', { status: 503 });
	let form: FormData;
	try { form = await request.formData(); } catch { return new Response('Bad request.', { status: 400 }); }
	const username = String(form.get('username') || '');
	const password = String(form.get('password') || '');
	const remember = form.get('remember') === 'yes';
	if (!(await ownerCredentialsMatch(username, password, secrets))) {
		return redirect('/owner/login/?error=invalid', 303);
	}
	const session = await issueOwnerSession(secrets.username, secrets.sessionSecret, remember);
	return new Response(null, {
		status: 303,
		headers: {
			Location: '/owner/',
			'Set-Cookie': ownerSessionCookie(session, url.protocol === 'https:', remember),
			'Cache-Control': 'no-store',
		},
	});
};
