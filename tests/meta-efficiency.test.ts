import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('successful browser CAPI delivery performs no D1 write', () => {
	const meta = read('../src/lib/meta.ts');
	const directStart = meta.indexOf('if (!durable)');
	const durableStart = meta.indexOf("`INSERT OR IGNORE INTO meta_events (event_id,event_name,payload_json,status)", directStart);
	assert.ok(directStart >= 0 && durableStart > directStart);
	const directPath = meta.slice(directStart, durableStart);
	assert.match(directPath, /const delivery = await deliverPayload/);
	assert.match(directPath, /if \(!delivery\.ok\)[\s\S]*INSERT OR IGNORE INTO meta_events/);
	assert.doesNotMatch(directPath.split('if (!delivery.ok)')[0], /\.prepare\s*\(/);
	assert.match(meta, /sendPreparedEvent\(input, runtimeEnv, false\)/);
});

test('purchase remains write-before-send durable', () => {
	const meta = read('../src/lib/meta.ts');
	const orders = read('../src/lib/orders.ts');
	assert.match(meta, /export async function sendDurableMetaEvent/);
	assert.match(meta, /sendPreparedEvent\(input, runtimeEnv, true\)/);
	assert.match(orders, /sendDurableMetaEvent\(\{/);
	assert.doesNotMatch(orders, /sendMetaEvent\(\{/);
	const durableInsert = meta.indexOf("`INSERT OR IGNORE INTO meta_events (event_id,event_name,payload_json,status)");
	const durableDeliver = meta.indexOf('return claimAndDeliver(db, eventId, runtimeEnv)', durableInsert);
	assert.ok(durableInsert >= 0 && durableDeliver > durableInsert);
});

test('Purchase is server-authoritative and cannot be inflated by the browser Pixel', () => {
	const client = read('../public/scripts/meta-tracking.js');
	const thankYou = read('../src/pages/thank-you.astro');
	const base = read('../src/layouts/Base.astro');

	assert.match(client, /fbq\('set', 'autoConfig', false, PIXEL_ID\)/);
	assert.match(client, /String\(eventName \|\| ''\) === 'Purchase'/);
	assert.doesNotMatch(thankYou, /jvTrack\([\s\S]{0,80}'Purchase'/);
	assert.match(base, /meta-tracking\.js\?v=20260715-purchase-one/);
});

test('failed browser events retain both browser and server retry paths', () => {
	const endpoint = read('../src/pages/api/meta/events.ts');
	const client = read('../public/scripts/meta-tracking.js');
	assert.match(endpoint, /waitUntil\(retryOneFailedMetaEvent/);
	assert.match(endpoint, /shouldProbeMetaRetry\(eventId\)/);
	assert.match(endpoint, /delivery\.ok \? 202/);
	assert.match(endpoint, /: 503/);
	assert.match(client, /if \(!response\.ok\) throw new Error/);
	assert.match(client, /catch\(function \(\) \{ beaconDelivery\(payload\); \}\)/);
	assert.match(client, /DELIVERY_OUTBOX_KEY/);
});

test('empty Meta retry probes are sampled and an hourly scheduled probe guarantees recovery', () => {
	const endpoint = read('../src/pages/api/meta/events.ts');
	const worker = read('../src/worker.ts');
	assert.match(endpoint, /RETRY_PROBE_SAMPLE = 32/);
	assert.match(endpoint, /Math\.imul/);
	assert.match(worker, /await retryOneFailedMetaEvent\(runtimeEnv\)/);
});

test('retry index excludes successful events from index write amplification', () => {
	const initialMigration = read('../migrations/0019_meta_delivery_efficiency.sql');
	const recoveryMigration = read('../migrations/0020_meta_stale_delivery_recovery.sql');
	assert.match(initialMigration, /DROP INDEX IF EXISTS idx_meta_events_retry/);
	assert.match(recoveryMigration, /DROP INDEX IF EXISTS idx_meta_events_retry_failed/);
	assert.match(recoveryMigration, /CREATE INDEX IF NOT EXISTS idx_meta_events_retry_recoverable/);
	assert.match(recoveryMigration, /WHERE status IN \('failed', 'sending'\)/);
});

test('retry queue recovers interrupted in-flight deliveries with the original event id', () => {
	const meta = read('../src/lib/meta.ts');
	// The recovery query must lead with `status IN ('failed','sending')` so the
	// partial index idx_meta_events_retry_recoverable is used instead of a full
	// meta_events scan (that scan, run after every tracked page view, was tens
	// of millions of D1 rows read per day).
	assert.match(meta, /WHERE status IN \('failed','sending'\)/);
	assert.match(meta, /status='failed' OR updated_at < datetime\('now','-5 minutes'\)/);
	assert.match(meta, /if \(row\) await claimAndDeliver\(runtimeEnv\.DB, row\.event_id, runtimeEnv\)/);
});
