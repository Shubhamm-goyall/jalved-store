import test from 'node:test';
import assert from 'node:assert/strict';
import { areaPath, chartPoints, linePath, mergeDailySeries } from '../src/lib/chart.ts';

test('chart geometry stays inside its view box and handles empty data', () => {
	assert.deepEqual(chartPoints([]), []);
	assert.equal(linePath([]), '');
	assert.equal(areaPath([]), '');
	const points = chartPoints([0, 5, 10], 100, 80, 10);
	assert.deepEqual(points.map((point) => point.x), [10, 50, 90]);
	assert.ok(points.every((point) => point.y >= 10 && point.y <= 70));
	assert.match(linePath([0, 5, 10], 100, 80, 10), /^M10\.0,70\.0 L50\.0,40\.0 L90\.0,10\.0$/);
	assert.equal(chartPoints([5], 100, 80, 10, 10)[0].y, 40);
});

test('daily datasets merge without inventing missing values', () => {
	assert.deepEqual(mergeDailySeries([
		[{ day: '2026-07-10', sessions: 4 }, { day: '2026-07-11', sessions: 5 }],
		[{ day: '2026-07-11', orders: 2 }],
	]), [
		{ day: '2026-07-10', sessions: 4 },
		{ day: '2026-07-11', sessions: 5, orders: 2 },
	]);
});
