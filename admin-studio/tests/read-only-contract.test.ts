import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { assertReadOnlySql, withD1ReadRetry } from '../src/lib/readonly-db.ts';

test('accepts SELECT and CTE queries', () => {
	assert.equal(assertReadOnlySql('SELECT id FROM orders WHERE id = ?'), 'SELECT id FROM orders WHERE id = ?');
	assert.match(assertReadOnlySql('WITH totals AS (SELECT total FROM orders) SELECT SUM(total) FROM totals'), /^WITH/);
	assert.equal(
		assertReadOnlySql("SELECT replace(phone, '+91', '') phone FROM orders"),
		"SELECT replace(phone, '+91', '') phone FROM orders",
	);
});

test('rejects mutation SQL, pragmas, comments hiding mutations, and multiple statements', () => {
	for (const sql of [
		'UPDATE orders SET status = ?',
		'WITH changed AS (DELETE FROM orders RETURNING *) SELECT * FROM changed',
		'/* read */ INSERT INTO orders DEFAULT VALUES',
		'REPLACE INTO orders (id) VALUES (1)',
		'PRAGMA table_info(orders)',
		'SELECT 1; DELETE FROM orders',
	]) assert.throws(() => assertReadOnlySql(sql));
});

test('read-only production queries retry bounded D1 internal failures', async () => {
	let attempts = 0;
	const delays: number[] = [];
	const value = await withD1ReadRetry(async () => {
		attempts += 1;
		if (attempts < 3) throw new Error('D1_ERROR: internal error; reference = studio-test');
		return 1;
	}, async (delay) => { delays.push(delay); });
	assert.equal(value, 1);
	assert.equal(attempts, 3);
	assert.deepEqual(delays, [80, 240]);
});

test('a hanging D1 read is bounded without launching duplicate retries', async () => {
	let attempts = 0;
	await assert.rejects(
		withD1ReadRetry(async () => { attempts += 1; return new Promise<number>(() => {}); }, async () => {}, 5),
		/timed out after 5ms/,
	);
	assert.equal(attempts, 1);
});

function files(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		return entry.isDirectory() ? files(path) : [path];
	});
}

test('all production D1 access is confined to the read-only adapter', () => {
	const src = new URL('../src/', import.meta.url).pathname;
	// lib/studio-db.ts is the single writable module, and it may only write to
	// the studio's OWN database (env.STUDIO_DB) — never the production store DB.
	for (const file of files(src).filter((path) => /\.(?:ts|astro)$/.test(path))) {
		const text = readFileSync(file, 'utf8');
		const relative = file.slice(src.length);
		if (!['lib/readonly-db.ts', 'lib/source.ts', 'lib/studio-db.ts'].includes(relative)) {
			assert.doesNotMatch(text, /\.run\s*\(|\.exec\s*\(|env\.DB\.prepare|env\.DB\.batch/, `${relative} bypasses the read-only adapter`);
		}
		if (relative === 'lib/source.ts') assert.doesNotMatch(text, /\.prepare\s*\(|\.batch\s*\(/, 'source bridge may not issue queries');
		if (relative === 'lib/studio-db.ts') {
			assert.doesNotMatch(text, /env\.DB\b|\benv\s*\)\s*\.DB\b/, 'studio-db may not reference the production store DB');
			assert.doesNotMatch(text, /\b(?:INSERT|UPDATE|DELETE|REPLACE)\s+(?:INTO\s+)?(?:orders(?!_)|customers|settings|sessions|pending_payments|abandoned_checkouts|pincodes|counters|site_assets)\b/i, 'studio-db may not mutate store tables');
			continue;
		}
		assert.doesNotMatch(text, /\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|VACUUM)\s+(?:INTO|TABLE|FROM|orders|customers|settings)/i, `${relative} contains mutation SQL`);
	}
});

test('studio writes stay in the studio database and the store-action proxy is confined', () => {
	const src = new URL('../src/', import.meta.url).pathname;
	const studioDb = readFileSync(join(src, 'lib/studio-db.ts'), 'utf8');
	assert.match(studioDb, /STUDIO_DB/, 'studio-db must use the STUDIO_DB binding');
	// Store mutations go through ONE allowlisted proxy module (lib/store-actions.ts)
	// that talks to the storefront Worker's token-gated admin APIs. No other file
	// may reference those endpoints or the storefront credential, and the proxy
	// itself may never touch a database directly.
	for (const file of files(src).filter((path) => /\.(?:ts|astro)$/.test(path))) {
		const text = readFileSync(file, 'utf8');
		const relative = file.slice(src.length);
		if (relative === 'lib/store-actions.ts') {
			assert.doesNotMatch(text, /env\.DB\b|STUDIO_DB|\.prepare\s*\(/, 'store actions may not touch any database directly');
			assert.match(text, /jalveda\.store/, 'store actions must proxy the storefront Worker');
			continue;
		}
		assert.doesNotMatch(text, /\/api\/admin\/(?:settings|logo|products|payu-reconcile|cashfree-reconcile|nimbus-(?:retry|connect|test|webhook-test|backfill))/, `${relative} may not call production admin APIs outside the proxy`);
		assert.doesNotMatch(text, /STORE_ADMIN_TOKEN/, `${relative} may not hold the storefront credential`);
	}
	const sourceText = files(src).filter((path) => /\.(?:ts|astro)$/.test(path)).map((path) => readFileSync(path, 'utf8')).join('\n');
	assert.doesNotMatch(sourceText, /ADMIN_STUDIO_(?:ANALYST_|SUPPORT_|VIEWER_)?TOKEN\b/, 'legacy token-only login must not remain');
});

test('deployment is isolated from the storefront Worker', () => {
	const config = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
	assert.match(config, /"name"\s*:\s*"jalved-admin-studio"/);
	assert.doesNotMatch(config, /"name"\s*:\s*"jalved-store"/);
	assert.match(config, /"STUDIO_ACCESS_MODE"\s*:\s*"read_only"/);
});
