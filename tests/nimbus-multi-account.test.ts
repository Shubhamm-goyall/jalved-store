import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('multi-account Nimbus credentials are encrypted and product routes are explicit', () => {
	const accounts = read('../src/lib/nimbus-accounts.ts');
	const crypto = read('../src/lib/secret-box.ts');
	const migration = read('../migrations/0027_nimbus_multi_account_owner_panel.sql');
	assert.match(crypto, /AES-GCM/);
	assert.match(crypto, /NIMBUS_CREDENTIAL_KEY/);
	assert.match(accounts, /nimbus_product_routes/);
	assert.match(accounts, /is_default/);
	assert.match(accounts, /different Nimbus accounts/);
	assert.match(accounts, /defaultAccount\?\.id \|\| 'legacy'/);
	assert.match(accounts, /DELETE FROM settings/);
	assert.match(accounts, /NIMBUS_WEBHOOK_SECRET/);
	assert.match(migration, /api_key_ciphertext/);
	assert.doesNotMatch(migration, /\bapi_key\s+TEXT\b/);
});

test('account webhooks and historical backfills never cross Nimbus account boundaries', () => {
	const webhook = read('../src/pages/api/nimbus/webhook.ts');
	const backfill = read('../src/lib/nimbus-backfill.ts');
	assert.match(webhook, /accountGuard = accountId \? ` AND nimbus_account_id=\?`/);
	assert.doesNotMatch(webhook, /nimbus_account_id IS NULL\)/);
	assert.match(backfill, /accountId \? ` AND nimbus_account_id=\?` : ` AND nimbus_account_id IS NULL`/);
});

test('orders permanently record their selected Nimbus account for safe retries', () => {
	const orders = read('../src/lib/orders.ts');
	const retry = read('../src/pages/api/admin/nimbus-retry.ts');
	const migration = read('../migrations/0027_nimbus_multi_account_owner_panel.sql');
	assert.match(orders, /nimbus_account_id=COALESCE/);
	assert.match(retry, /pushOrderToNimbus\([^]*o\.nimbus_account_id\)/);
	assert.match(retry, /nimbus_account_id=COALESCE/);
	assert.match(migration, /ALTER TABLE orders ADD COLUMN nimbus_account_id/);
});

test('Owner Panel uses independent signed login and never browser-readable credential storage', () => {
	const auth = read('../src/lib/owner-auth.ts');
	const login = read('../src/pages/owner/login.astro');
	const panel = read('../src/pages/owner/index.astro');
	const script = read('../public/scripts/owner-panel.js');
	assert.match(auth, /OWNER_PANEL_USERNAME/);
	assert.match(auth, /OWNER_PANEL_PASSWORD/);
	assert.match(auth, /HttpOnly; SameSite=Strict/);
	assert.match(login, /\/api\/owner\/session/);
	assert.match(panel, /Product → Nimbus routing/);
	assert.doesNotMatch(`${login}\n${panel}\n${script}`, /localStorage|sessionStorage|indexedDB/);
});

test('a single-order Nimbus retry cannot silently duplicate a shipment', () => {
	// An order already accepted by Nimbus must not be pushed again: Nimbus keys
	// nothing on our order_number, so a second push produces a second shipment
	// carrying the SAME order number, and the UPDATE that follows overwrites
	// nimbus_id — orphaning the original. The bulk branch always filtered on
	// eligibility; the ?order= branch did not, which was the live duplicate path.
	const retry = read('../src/pages/api/admin/nimbus-retry.ts');

	// The eligibility predicate must be shared, not restated for one branch only.
	assert.match(retry, /const ELIGIBLE = `\(nimbus_status IS NULL OR nimbus_status = 'failed'\)`/);
	assert.match(
		retry,
		/one\s*\?\s*\(force \? `order_number = \?` : `order_number = \? AND \$\{ELIGIBLE\}`\)/,
		'a named order must be filtered by eligibility unless force=1 is explicit',
	);
	// The unguarded form must not reappear.
	assert.doesNotMatch(retry, /one\s*\n?\s*\?\s*`order_number = \?`\s*\n?\s*:/);

	// Refusal has to explain itself, or an operator will just find another route.
	assert.match(retry, /already on Nimbus/);
	assert.match(retry, /would create a second shipment with the same order number/);
	// A forced re-push must hand back the id it replaced; that shipment is still
	// live in Nimbus and somebody has to cancel it.
	assert.match(retry, /replacedNimbusId/);
});
