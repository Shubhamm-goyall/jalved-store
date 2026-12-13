import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
	containsDevanagari,
	normalizeDevanagariDigits,
	transliterateHindiForNimbus,
} from '../src/lib/hindi-transliteration.ts';

function geminiResponse(items: Array<{ id: string; text: string }>, finishReason = 'STOP'): Response {
	return Response.json({
		candidates: [{
			finishReason,
			content: { parts: [{ text: JSON.stringify({ items }) }] },
		}],
	});
}

test('detects Devanagari and normalizes Hindi address digits', () => {
	assert.equal(containsDevanagari('मकान नंबर १२'), true);
	assert.equal(containsDevanagari('Makan number 12'), false);
	assert.equal(normalizeDevanagariDigits('मकान १२३, गली ४'), 'मकान 123, गली 4');
});

test('English-only Nimbus fields bypass Gemini completely', async () => {
	let calls = 0;
	const result = await transliterateHindiForNimbus({
		name: 'Amit Kumar',
		address: 'House 12, Lal Darwaza',
		landmark: 'Near Hanuman Mandir',
		city: 'Lucknow',
		state: 'Uttar Pradesh',
	}, {}, async () => {
		calls += 1;
		throw new Error('must not be called');
	});
	assert.equal(calls, 0);
	assert.equal(result.address, 'House 12, Lal Darwaza');
});

test('batches only Devanagari spans into one structured Gemini request', async () => {
	let requestedUrl = '';
	let requestedInit: RequestInit | undefined;
	const result = await transliterateHindiForNimbus({
		name: 'अमित कुमार',
		address: 'House १२, मकान लाल दरवाजा',
		landmark: 'Near मंदिर',
		city: 'लखनऊ',
		state: 'Uttar Pradesh',
	}, { apiKey: 'test-key' }, async (input, init) => {
		requestedUrl = String(input);
		requestedInit = init;
		return geminiResponse([
			{ id: 's0', text: 'Amit' },
			{ id: 's1', text: 'Kumar' },
			{ id: 's2', text: 'makan' },
			{ id: 's3', text: 'lal' },
			{ id: 's4', text: 'darwaza' },
			{ id: 's5', text: 'mandir' },
			{ id: 's6', text: 'Lucknow' },
		]);
	});

	const url = new URL(requestedUrl);
	assert.equal(url.pathname, '/v1beta/models/gemini-3.1-flash-lite:generateContent');
	assert.equal(url.search, '');
	const headers = new Headers(requestedInit?.headers);
	assert.equal(headers.get('x-goog-api-key'), 'test-key');
	assert.equal(headers.get('content-type'), 'application/json; charset=UTF-8');
	const body = JSON.parse(String(requestedInit?.body));
	assert.equal(body.generationConfig.responseMimeType, 'application/json');
	assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'minimal');
	assert.equal(body.generationConfig.temperature, undefined);
	assert.deepEqual(body.generationConfig.responseSchema.properties.items.items.properties.id.enum,
		['s0', 's1', 's2', 's3', 's4', 's5', 's6']);
	const submitted = JSON.parse(body.contents[0].parts[0].text);
	assert.deepEqual(submitted.items, [
		{ id: 's0', text: 'अमित' },
		{ id: 's1', text: 'कुमार' },
		{ id: 's2', text: 'मकान' },
		{ id: 's3', text: 'लाल' },
		{ id: 's4', text: 'दरवाजा' },
		{ id: 's5', text: 'मंदिर' },
		{ id: 's6', text: 'लखनऊ' },
	]);
	assert.equal(body.contents[0].parts[0].text.includes('House 12'), false);
	assert.equal(body.contents[0].parts[0].text.includes('Near'), false);
	assert.deepEqual(result, {
		name: 'Amit Kumar',
		address: 'House 12, makan lal darwaza',
		landmark: 'Near mandir',
		city: 'Lucknow',
		state: 'Uttar Pradesh',
	});
});

test('Hindi fields fail safely when Gemini is not configured', async () => {
	await assert.rejects(
		transliterateHindiForNimbus({
			name: 'अमित', address: 'लखनऊ', city: 'लखनऊ', state: 'उत्तर प्रदेश',
		}, {}),
		/GEMINI_API_KEY/,
	);
});

test('rejects partial Gemini output instead of leaking Hindi to Nimbus', async () => {
	await assert.rejects(
		transliterateHindiForNimbus({
			name: 'Amit', address: 'मकान 12', city: 'Lucknow', state: 'Uttar Pradesh',
		}, { apiKey: 'test-key' }, async () => geminiResponse([{ id: 's0', text: 'Makan घर' }])),
		/manual review is required/,
	);
});

test('rejects missing, duplicate and unsafe Gemini fields', async () => {
	const fields = { name: 'अमित', address: 'मकान', city: 'Lucknow', state: 'Uttar Pradesh' };
	await assert.rejects(
		transliterateHindiForNimbus(fields, { apiKey: 'test-key' }, async () => geminiResponse([{ id: 's0', text: 'Amit' }])),
		/incomplete response/,
	);
	await assert.rejects(
		transliterateHindiForNimbus(fields, { apiKey: 'test-key' }, async () => geminiResponse([
			{ id: 's0', text: 'Amit' }, { id: 's0', text: 'makan' },
		])),
		/unexpected or duplicate fields/,
	);
	await assert.rejects(
		transliterateHindiForNimbus({ ...fields, name: 'Amit' }, { apiKey: 'test-key' }, async () => geminiResponse([
			{ id: 's0', text: 'makan123' },
		])),
		/unsafe word/,
	);
});

test('surfaces Gemini quota errors without retrying or exposing the address', async () => {
	let calls = 0;
	await assert.rejects(
		transliterateHindiForNimbus({
			name: 'Amit', address: 'मकान', city: 'Lucknow', state: 'Uttar Pradesh',
		}, { apiKey: 'test-key' }, async () => {
			calls++;
			return Response.json({ error: { message: 'Quota exhausted' } }, { status: 429 });
		}),
		/Quota exhausted/,
	);
	assert.equal(calls, 1);
});

test('production Gemini health check is authenticated, fictional, read-only and never creates an order', () => {
	const route = readFileSync(new URL('../src/pages/api/admin/gemini-transliteration-test.ts', import.meta.url), 'utf8');
	assert.match(route, /isAuthed\(request\)/);
	assert.match(route, /export const POST/);
	assert.match(route, /GEMINI_API_KEY/);
	assert.match(route, /मकान 12, गली नंबर 4/);
	assert.match(route, /Cache-Control.*no-store/s);
	assert.doesNotMatch(route, /orders\/create|INSERT|UPDATE|DELETE|env\.DB/);
});
