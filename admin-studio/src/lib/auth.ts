import type { StudioRole } from './permissions';
import { STUDIO_BASE } from './base.ts';

const COOKIE = 'jv_studio_session';
const encoder = new TextEncoder();
const EIGHT_HOURS = 8 * 60 * 60;
const THIRTY_DAYS = 30 * 24 * 60 * 60;

type SessionPayload = { v: 2; sub: string; role: StudioRole; iat: number; exp: number };
type StudioEnv = Partial<Env> & {
	ADMIN_STUDIO_OWNER_USERNAME?: string;
	ADMIN_STUDIO_OWNER_PASSWORD?: string;
	ADMIN_STUDIO_ANALYST_USERNAME?: string;
	ADMIN_STUDIO_ANALYST_PASSWORD?: string;
	ADMIN_STUDIO_SUPPORT_USERNAME?: string;
	ADMIN_STUDIO_SUPPORT_PASSWORD?: string;
	ADMIN_STUDIO_VIEWER_USERNAME?: string;
	ADMIN_STUDIO_VIEWER_PASSWORD?: string;
	ADMIN_STUDIO_SESSION_SECRET?: string;
};
type StudioCredential = { username: string; password: string; role: StudioRole };
export type ResolvedStudioSecrets = { credentials: StudioCredential[]; sessionSecret: string };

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

function safeEqual(a: Uint8Array, b: Uint8Array): boolean {
	const length = Math.max(a.length, b.length);
	let difference = a.length ^ b.length;
	for (let index = 0; index < length; index++) difference |= (a[index] || 0) ^ (b[index] || 0);
	return difference === 0;
}

function cookieValue(request: Request, name: string): string {
	for (const part of (request.headers.get('cookie') || '').split(';')) {
		const [key, ...rest] = part.trim().split('=');
		if (key === name) return decodeURIComponent(rest.join('='));
	}
	return '';
}

function isLocal(url: URL): boolean {
	return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1';
}

export function resolveStudioSecrets(env: StudioEnv, requestUrl: URL): ResolvedStudioSecrets | null {
	if (env.ADMIN_STUDIO_OWNER_USERNAME && env.ADMIN_STUDIO_OWNER_PASSWORD && env.ADMIN_STUDIO_SESSION_SECRET) {
		const credentials: StudioCredential[] = [{ username: env.ADMIN_STUDIO_OWNER_USERNAME, password: env.ADMIN_STUDIO_OWNER_PASSWORD, role: 'owner' }];
		const optional: Array<[string | undefined, string | undefined, StudioRole]> = [
			[env.ADMIN_STUDIO_ANALYST_USERNAME, env.ADMIN_STUDIO_ANALYST_PASSWORD, 'analyst'],
			[env.ADMIN_STUDIO_SUPPORT_USERNAME, env.ADMIN_STUDIO_SUPPORT_PASSWORD, 'support'],
			[env.ADMIN_STUDIO_VIEWER_USERNAME, env.ADMIN_STUDIO_VIEWER_PASSWORD, 'viewer'],
		];
		for (const [username, password, role] of optional) if (username && password) credentials.push({ username, password, role });
		return { credentials, sessionSecret: env.ADMIN_STUDIO_SESSION_SECRET };
	}
	if (isLocal(requestUrl)) return { credentials: [{ username: 'admin', password: 'studio-dev-password', role: 'owner' }], sessionSecret: 'local-studio-session-secret-not-for-production' };
	return null;
}

export async function credentialsMatch(input: string, expected: string): Promise<boolean> {
	return safeEqual(await hmac(input, expected), await hmac(expected, expected));
}

export async function matchStudioCredential(username: string, password: string, secrets: ResolvedStudioSecrets): Promise<{ role: StudioRole; subject: string } | null> {
	let matched: { role: StudioRole; subject: string } | null = null;
	for (const credential of secrets.credentials) {
		const [usernameMatches, passwordMatches] = await Promise.all([
			credentialsMatch(username.trim().toLowerCase(), credential.username.trim().toLowerCase()),
			credentialsMatch(password, credential.password),
		]);
		if (usernameMatches && passwordMatches) matched = { role: credential.role, subject: credential.username };
	}
	return matched;
}

export async function issueSession(secret: string, role: StudioRole = 'owner', subject = 'admin', remember = false): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const payload: SessionPayload = { v: 2, sub: subject.slice(0, 80), role, iat: now, exp: now + (remember ? THIRTY_DAYS : EIGHT_HOURS) };
	const encoded = base64url(encoder.encode(JSON.stringify(payload)));
	return `${encoded}.${base64url(await hmac(encoded, secret))}`;
}

export async function verifySession(request: Request, env: StudioEnv): Promise<App.Locals['studioSession'] | null> {
	const secrets = resolveStudioSecrets(env, new URL(request.url));
	if (!secrets) return null;
	const value = cookieValue(request, COOKIE);
	const [encoded, signature, ...extra] = value.split('.');
	if (!encoded || !signature || extra.length) return null;
	let supplied: Uint8Array;
	try { supplied = decodeBase64url(signature); } catch { return null; }
	if (!safeEqual(supplied, await hmac(encoded, secrets.sessionSecret))) return null;
	try {
		const payload = JSON.parse(new TextDecoder().decode(decodeBase64url(encoded))) as SessionPayload;
		const now = Math.floor(Date.now() / 1000);
		if (payload.v !== 2 || !payload.sub || payload.iat > now + 60 || payload.exp <= now || payload.exp - payload.iat > THIRTY_DAYS) return null;
		if (!['owner', 'analyst', 'support', 'viewer'].includes(payload.role)) return null;
		return { subject: payload.sub, role: payload.role, expiresAt: payload.exp };
	} catch {
		return null;
	}
}

export function sessionCookie(value: string, secure: boolean, remember = false): string {
	return `${COOKIE}=${encodeURIComponent(value)}; Path=${STUDIO_BASE || '/'}; HttpOnly; SameSite=Strict${remember ? `; Max-Age=${THIRTY_DAYS}` : ''}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(secure: boolean): string {
	return `${COOKIE}=; Path=${STUDIO_BASE || '/'}; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}
