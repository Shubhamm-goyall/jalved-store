import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { REPORTING_PERIODS, parseDateRange, parseRange, rangeCondition, rangeQuery } from '../src/lib/date-range.ts';
import { sqliteOffsetModifier } from '../src/lib/timezones.ts';
import { matchesWordQuery, searchTokens } from '../src/lib/search.ts';

test('custom calendar ranges validate dates, ordering, aliases, columns, and IST boundaries', () => {
	const range = parseDateRange(new URLSearchParams('range=custom&from=2026-07-09&to=2026-07-11'));
	assert.deepEqual(range, { key: 'custom', from: '2026-07-09', to: '2026-07-11' });
	assert.equal(rangeQuery(range), 'range=custom&from=2026-07-09&to=2026-07-11');
	assert.equal(rangeCondition(range, 'a', 'updated_at'), "a.updated_at >= datetime('2026-07-09','-330 minutes') AND a.updated_at < datetime('2026-07-11','+1 day','-330 minutes')");
	assert.deepEqual(parseDateRange(new URLSearchParams('range=custom&from=2026-07-12&to=2026-07-11')), { key: '30d', from: '', to: '' });
	assert.deepEqual(parseDateRange(new URLSearchParams('range=custom&from=not-a-date&to=2026-07-11')), { key: '30d', from: '', to: '' });
	assert.match(rangeCondition('today'), /\+330 minutes.*start of day.*-330 minutes/);
});

test('every reporting preset parses and uses the intended local calendar window', () => {
	assert.deepEqual(REPORTING_PERIODS.map(({ label }) => label), [
		'Today',
		'Yesterday',
		'Today and yesterday',
		'Last 7 days',
		'Last 14 days',
		'Last 28 days',
		'Last 30 days',
		'This week',
		'Last week',
		'This month',
		'Last month',
		'Last 90 days',
		'All time',
	]);
	for (const { key } of REPORTING_PERIODS) assert.equal(parseRange(key), key);
	assert.equal(parseRange('not-a-period'), '30d');
	assert.match(rangeCondition('yesterday'), /'-1 day','start of day'.* AND created_at < datetime\('now','\+330 minutes','start of day'/);
	assert.match(rangeCondition('2d'), /'\+330 minutes','-1 days','start of day','-330 minutes'/);
	assert.match(rangeCondition('14d'), /'\+330 minutes','-13 days','start of day','-330 minutes'/);
	assert.match(rangeCondition('28d'), /'\+330 minutes','-27 days','start of day','-330 minutes'/);
	assert.match(rangeCondition('this_week'), /strftime\('%w'.*\+6\)%7/);
	assert.match(rangeCondition('last_week'), /\+6\)%7\)\+7.* AND created_at < .*\+6\)%7/);
	assert.match(rangeCondition('this_month'), /'start of month','-330 minutes'/);
	assert.match(rangeCondition('last_month'), /'start of month','-1 month','-330 minutes'.* AND created_at < .*'start of month'/);
	assert.equal(rangeCondition('all'), '1=1');
});

test('a product reporting timezone reaches the SQL for both day buckets and the range window', async () => {
	// Regression: getProductInsight computed the offset modifier but the daily
	// query still had '+330 minutes' hardcoded, so picking a zone changed
	// nothing on screen. Both the bucket and the window must carry the offset.
	const ict = 420;
	assert.equal(sqliteOffsetModifier(ict), '+420 minutes');
	assert.equal(sqliteOffsetModifier(-480), '-480 minutes');
	assert.match(rangeCondition('today', 'o', 'created_at', ict), /\+420 minutes.*start of day.*-420 minutes/);
	assert.match(rangeCondition('7d', 'o', 'created_at', ict), /'\+420 minutes','-6 days','start of day','-420 minutes'/);
	const custom = parseDateRange(new URLSearchParams('range=custom&from=2026-07-09&to=2026-07-11'));
	assert.equal(rangeCondition(custom, 'o', 'created_at', ict), "o.created_at >= datetime('2026-07-09','-420 minutes') AND o.created_at < datetime('2026-07-11','+1 day','-420 minutes')");
	// Omitting the offset must stay byte-identical to the old IST-only SQL.
	assert.equal(rangeCondition('30d'), rangeCondition('30d', '', 'created_at', 330));

	const data = readFileSync(new URL('../src/lib/data.ts', import.meta.url), 'utf8');
	const insight = data.slice(data.indexOf('export async function getProductInsight'));
	const body = insight.slice(0, insight.indexOf('\nexport '));
	assert.doesNotMatch(body, /\+330 minutes/, 'getProductInsight must never hardcode the IST offset');
	assert.match(body, /date\(o\.created_at,'\$\{dayOffset\}'\)/, 'day buckets must use the product offset');
	assert.match(body, /rangeCondition\(range, 'o', 'created_at', offsetMinutes\)/, 'range window must use the product offset');

	// The products LIST is where the picker lives, so it must vary the window
	// per slug too — it ran one global IST query, which is why changing the
	// dropdown moved nothing on that page.
	const perf = data.slice(data.indexOf('export async function getProductPerformance'));
	const perfBody = perf.slice(0, perf.indexOf('\nexport '));
	assert.match(perfBody, /offsetBySlug/, 'product performance must accept per-slug offsets');
	assert.match(perfBody, /CASE primary_slug/, 'per-slug windows must resolve in one scan, not one query per product');
	assert.match(perfBody, /values\.push\(slug\)/, 'slugs must be bound, never interpolated into SQL');
});

test('product search accepts independent partial words in any order', () => {
	const product = 'Sugar Balance Vijaysaar Wood Glass JalVed wellness';
	assert.deepEqual(searchTokens('  glass   sugar '), ['glass','sugar']);
	assert.equal(matchesWordQuery(product, 'glass'), true);
	assert.equal(matchesWordQuery(product, 'vijay wood'), true);
	assert.equal(matchesWordQuery(product, 'wood sugar'), true);
	assert.equal(matchesWordQuery(product, 'nabhi glass'), false);
});
