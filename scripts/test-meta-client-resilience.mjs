import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/scripts/meta-tracking.js', import.meta.url), 'utf8');
const storage = new Map();
let cookieValue = '';

function localStorageMock() {
	return {
		getItem(key) { return storage.has(key) ? storage.get(key) : null; },
		setItem(key, value) { storage.set(key, String(value)); },
		removeItem(key) { storage.delete(key); },
	};
}

async function runClient({ failFetch, queued = [] }) {
	const requests = [];
	const beacons = [];
	const listeners = {};
	const document = {
		get cookie() { return cookieValue; },
		set cookie(value) { cookieValue = cookieValue ? `${cookieValue}; ${value}` : value; },
	};
	const window = {
		JV_META_PIXEL_ID: '2050244739074289',
		location: { hostname: 'localhost', search: '', href: 'http://localhost:8787/products/test/' },
		crypto: globalThis.crypto,
		addEventListener(name, handler) { listeners[name] = handler; },
		jvTrack: Object.assign(function () {}, { queue: queued }),
	};
	const context = {
		window,
		document,
		navigator: {
			sendBeacon(url, blob) { beacons.push({ url, blob }); return true; },
		},
		localStorage: localStorageMock(),
		fetch(url, options) {
			const payload = JSON.parse(options.body);
			requests.push({ url, payload });
			return failFetch ? Promise.reject(new Error('offline')) : Promise.resolve({ ok: true });
		},
		Blob,
		URLSearchParams,
		Uint32Array,
		Date,
		Math,
		JSON,
		Object,
		Array,
		String,
		Number,
		RegExp,
		console: { debug() {}, error() {} },
		setTimeout,
		clearTimeout,
	};
	vm.runInNewContext(source, context, { filename: 'meta-tracking.js' });
	await new Promise((resolve) => setTimeout(resolve, 10));
	return { context, requests, beacons, listeners };
}

const first = await runClient({
	failFetch: true,
	queued: [['ViewContent', {
		value: 699,
		currency: 'INR',
		content_type: 'product',
		content_ids: ['variant-1'],
	}]],
});
first.context.window.jvTrack('AddPaymentInfo', { value: 699, currency: 'INR' }, { userData: { phone: '9000000000' } });
await new Promise((resolve) => setTimeout(resolve, 10));

const storedAfterFailure = JSON.parse(storage.get('jv_meta_delivery_outbox_v1') || '[]');
assert.equal(storedAfterFailure.length, 2, 'Only PageView and ViewContent should persist');
assert.deepEqual(storedAfterFailure.map((entry) => entry.payload.event_name).sort(), ['PageView', 'ViewContent']);
assert.ok(storedAfterFailure.every((entry) => entry.payload.event_id.startsWith('jalveda:')));
assert.equal((storage.get('jv_meta_delivery_outbox_v1') || '').includes('9000000000'), false, 'PII must never enter the browser retry outbox');
assert.ok(first.beacons.length >= 3, 'Failed deliveries should fall back to sendBeacon');

const failedIds = storedAfterFailure.map((entry) => entry.payload.event_id).sort();
const second = await runClient({ failFetch: false });
await new Promise((resolve) => setTimeout(resolve, 20));
const replayedIds = second.requests.map((request) => request.payload.event_id);
assert.ok(failedIds.every((id) => replayedIds.includes(id)), 'Every failed event must replay with its original ID');
assert.equal(JSON.parse(storage.get('jv_meta_delivery_outbox_v1') || '[]').length, 0, 'Acknowledged events should leave the outbox');
assert.ok(second.requests.some((request) => request.payload.event_name === 'PageView'), 'The new page still needs its fresh PageView');

// On production hosts CAPI must receive PageView immediately, while Meta's
// third-party browser library waits until load/idle so it cannot delay LCP.
{
	const requests = [];
	const insertedScripts = [];
	const listeners = {};
	let productionCookie = '';
	const document = {
		readyState: 'loading',
		get cookie() { return productionCookie; },
		set cookie(value) { productionCookie = productionCookie ? `${productionCookie}; ${value}` : value; },
		createElement() { return {}; },
		getElementsByTagName() {
			return [{ parentNode: { insertBefore(node) { insertedScripts.push(node.src); } } }];
		},
	};
	const window = {
		JV_META_PIXEL_ID: '2050244739074289',
		location: { hostname: 'jalveda.store', search: '', href: 'https://jalveda.store/products/test/' },
		crypto: globalThis.crypto,
		addEventListener(name, handler) { listeners[name] = handler; },
		jvTrack: Object.assign(function () {}, { queue: [] }),
	};
	const fastTimer = (handler, delay) => setTimeout(handler, Math.min(delay, 25));
	vm.runInNewContext(source, {
		window,
		document,
		navigator: { sendBeacon() { return true; } },
		localStorage: localStorageMock(),
		fetch(url, options) {
			requests.push({ url, payload: JSON.parse(options.body) });
			return Promise.resolve({ ok: true });
		},
		Blob,
		URLSearchParams,
		Uint32Array,
		Date,
		Math,
		JSON,
		Object,
		Array,
		String,
		Number,
		RegExp,
		console: { debug() {}, error() {} },
		setTimeout: fastTimer,
		clearTimeout,
	}, { filename: 'meta-tracking-production.js' });

	assert.ok(requests.some((request) => request.payload.event_name === 'PageView'), 'CAPI PageView must start immediately');
	assert.equal(insertedScripts.length, 0, 'Meta browser library must not enter the critical render path');
	listeners.load();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.deepEqual(insertedScripts, ['https://connect.facebook.net/en_US/fbevents.js']);
	assert.ok(window.fbq.queue.some((args) => args[0] === 'trackSingle' && args[2] === 'PageView'));
}

console.log('Meta client resilience passed: immediate CAPI, delayed browser pixel, fetch failure, sendBeacon fallback, PII exclusion, stable-ID replay, and outbox cleanup.');
