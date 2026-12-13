import { env } from 'cloudflare:workers';

const COOKIE = 'jv_owner_session';
const encoder = new TextEncoder();
const EIGHT_HOURS = 8 * 60 * 60;
const THIRTY_DAYS = 30 * 24 * 60 * 60;

type OwnerPayload = { v: 1; sub: string; iat: number; exp: number };
type OwnerSecrets = { username: string; password: string; sessionSecret: string };

function base64url(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64url(value: string): Uint8Array {
	const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
	const binary = atob(padded);
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function hmac(value: string, secret: string): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
}

function safeEqual(left: Uint8Array, right: Uint8Array): boolean {
	const length = Math.max(left.length, right.length);
	let difference = left.length ^ right.length;
	for (let index = 0; index < length; index++) difference |= (left[index] || 0) ^ (right[index] || 0);
	return difference === 0;
}

function cookieValue(request: Request): string {
	for (const part of (request.headers.get('cookie') || '').split(';')) {
		const [key, ...rest] = part.trim().split('=');
		if (key === COOKIE) return decodeURIComponent(rest.join('='));
	}
	return '';
}

function isLocal(url: URL): boolean {
	return ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
}

export function resolveOwnerSecrets(requestUrl: URL): OwnerSecrets | null {
	const runtime = env as typeof env & {
		OWNER_PANEL_USERNAME?: string;
		OWNER_PANEL_PASSWORD?: string;
		OWNER_PANEL_SESSION_SECRET?: string;
	};
	if (runtime.OWNER_PANEL_USERNAME && runtime.OWNER_PANEL_PASSWORD && runtime.OWNER_PANEL_SESSION_SECRET) {
		return {
			username: runtime.OWNER_PANEL_USERNAME,
			password: runtime.OWNER_PANEL_PASSWORD,
			sessionSecret: runtime.OWNER_PANEL_SESSION_SECRET,
		};
	}
	if (isLocal(requestUrl)) {
		return {
			username: 'owner',
			password: 'owner-dev-password',
			sessionSecret: 'local-owner-session-secret-not-for-production',
		};
	}
	return null;
}

export async function ownerCredentialsMatch(username: string, password: string, secrets: OwnerSecrets): Promise<boolean> {
	const [userMatches, passwordMatches] = await Promise.all([
		safeEqual(
			await hmac(username.trim().toLowerCase(), secrets.username.trim().toLowerCase()),
			await hmac(secrets.username.trim().toLowerCase(), secrets.username.trim().toLowerCase()),
		),
		safeEqual(await hmac(password, secrets.password), await hmac(secrets.password, secrets.password)),
	]);
	return userMatches && passwordMatches;
}

export async function issueOwnerSession(subject: string, secret: string, remember: boolean): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const payload: OwnerPayload = { v: 1, sub: subject.slice(0, 80), iat: now, exp: now + (remember ? THIRTY_DAYS : EIGHT_HOURS) };
	const encoded = base64url(encoder.encode(JSON.stringify(payload)));
	return `${encoded}.${base64url(await hmac(encoded, secret))}`;
}

export async function verifyOwnerSession(request: Request): Promise<{ subject: string; expiresAt: number } | null> {
	const secrets = resolveOwnerSecrets(new URL(request.url));
	if (!secrets) return null;
	const [encoded, signature, ...extra] = cookieValue(request).split('.');
	if (!encoded || !signature || extra.length) return null;
	let supplied: Uint8Array;
	try { supplied = decodeBase64url(signature); } catch { return null; }
	if (!safeEqual(supplied, await hmac(encoded, secrets.sessionSecret))) return null;
	try {
		const payload = JSON.parse(new TextDecoder().decode(decodeBase64url(encoded))) as OwnerPayload;
		const now = Math.floor(Date.now() / 1000);
		if (payload.v !== 1 || !payload.sub || payload.iat > now + 60 || payload.exp <= now || payload.exp - payload.iat > THIRTY_DAYS) return null;
		return { subject: payload.sub, expiresAt: payload.exp };
	} catch {
		return null;
	}
}

export function ownerSessionCookie(value: string, secure: boolean, remember: boolean): string {
	return `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict${remember ? `; Max-Age=${THIRTY_DAYS}` : ''}${secure ? '; Secure' : ''}`;
}

export function clearOwnerSessionCookie(secure: boolean): string {
	return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function ownerResponse(response: Response): Response {
	response.headers.set('Cache-Control', 'private, no-store, max-age=0');
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'same-origin');
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	response.headers.set(
		'Content-Security-Policy',
		"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
	);
	return response;
}
