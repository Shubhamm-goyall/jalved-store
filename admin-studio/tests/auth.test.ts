import assert from 'node:assert/strict';
import test from 'node:test';
import { credentialsMatch, issueSession, matchStudioCredential, resolveStudioSecrets, sessionCookie, verifySession } from '../src/lib/auth.ts';

const productionEnv = {
	ADMIN_STUDIO_OWNER_USERNAME: 'admin',
	ADMIN_STUDIO_OWNER_PASSWORD: 'strong-owner-password',
	ADMIN_STUDIO_ANALYST_USERNAME: 'analyst',
	ADMIN_STUDIO_ANALYST_PASSWORD: 'strong-analyst-password',
	ADMIN_STUDIO_SESSION_SECRET: 'a-production-length-session-secret',
};

test('production username/password authentication fails closed when required secrets are missing', () => {
	assert.equal(resolveStudioSecrets({}, new URL('https://studio.jalveda.store/')), null);
	assert.equal(resolveStudioSecrets({ ADMIN_STUDIO_OWNER_USERNAME: 'admin', ADMIN_STUDIO_SESSION_SECRET: 'signing' }, new URL('https://studio.jalveda.store/')), null);
	assert.deepEqual(resolveStudioSecrets(productionEnv, new URL('https://studio.jalveda.store/'))?.credentials.map(({username,role})=>({username,role})), [
		{ username: 'admin', role: 'owner' }, { username: 'analyst', role: 'analyst' },
	]);
});

test('local development fallback never applies to a production hostname', () => {
	assert.deepEqual(resolveStudioSecrets({}, new URL('http://localhost:8790/')), {
		credentials: [{ username: 'admin', password: 'studio-dev-password', role: 'owner' }],
		sessionSecret: 'local-studio-session-secret-not-for-production',
	});
	assert.equal(resolveStudioSecrets({}, new URL('https://jalveda.store/')), null);
});

test('username and password must both match and username matching is case-insensitive', async () => {
	const secrets = resolveStudioSecrets(productionEnv, new URL('https://studio.jalveda.store/'))!;
	assert.deepEqual(await matchStudioCredential('ADMIN', 'strong-owner-password', secrets), { role: 'owner', subject: 'admin' });
	assert.equal(await matchStudioCredential('admin', 'wrong', secrets), null);
	assert.equal(await matchStudioCredential('wrong', 'strong-owner-password', secrets), null);
	assert.equal(await credentialsMatch('right', 'right'), true);
	assert.equal(await credentialsMatch('wrong', 'right'), false);
});

test('signed remembered sessions last 30 days without exposing the password to browser scripts', async () => {
	const secret = productionEnv.ADMIN_STUDIO_SESSION_SECRET;
	const token = await issueSession(secret, 'viewer', 'analyst', true);
	const cookie = sessionCookie(token, true, true);
	assert.match(cookie, /HttpOnly/);
	assert.match(cookie, /Secure/);
	assert.match(cookie, /SameSite=Strict/);
	assert.match(cookie, /Max-Age=2592000/);
	const validRequest = new Request('https://studio.jalveda.store/', { headers: { cookie } });
	const session = await verifySession(validRequest, productionEnv);
	assert.equal(session?.subject, 'analyst');
	assert.equal(session?.role, 'viewer');
	assert.ok((session?.expiresAt || 0) > Math.floor(Date.now() / 1000) + 29 * 24 * 60 * 60);
	const [payload, signature] = token.split('.');
	const tampered = `${payload}.${signature[0] === 'a' ? 'b' : 'a'}${signature.slice(1)}`;
	const badRequest = new Request('https://studio.jalveda.store/', { headers: { cookie: `jv_studio_session=${encodeURIComponent(tampered)}` } });
	assert.equal(await verifySession(badRequest, productionEnv), null);
});
