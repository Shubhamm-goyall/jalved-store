import assert from 'node:assert/strict';
import test from 'node:test';
import { reliableRead } from '../src/lib/reliable-read.ts';

test('identical Admin Studio reads are coalesced while one source request is in flight', async () => {
	let calls = 0;
	let release!: (value: number) => void;
	const gate = new Promise<number>((resolve) => { release = resolve; });
	const loader = async () => { calls += 1; return gate; };
	const key = `coalesce:${crypto.randomUUID()}`;
	const first = reliableRead(key, loader, { freshMs: 0, staleMs: 1000 });
	const second = reliableRead(key, loader, { freshMs: 0, staleMs: 1000 });
	release(42);
	const [a, b] = await Promise.all([first, second]);
	assert.equal(calls, 1);
	assert.equal(a.value, 42);
	assert.equal(b.value, 42);
});

test('a transient source failure serves the last successful in-memory snapshot', async () => {
	const key = `stale:${crypto.randomUUID()}`;
	await reliableRead(key, async () => ({ orders: 7 }), { freshMs: 0, staleMs: 1000 });
	await new Promise((resolve) => setTimeout(resolve, 2));
	const fallback = await reliableRead(key, async () => { throw new Error('D1_ERROR: internal error'); }, { freshMs: 0, staleMs: 1000 });
	assert.deepEqual(fallback.value, { orders: 7 });
	assert.equal(fallback.stale, true);
	assert.equal(fallback.source, 'stale');
});

