const DEVANAGARI = /[\u0900-\u097f]/u;
const DEVANAGARI_SPAN = /[\u0900-\u097f]+/gu;
const DEFAULT_GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com';
const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite';
const MAX_SPANS = 64;

export type GeminiTransliterationConfig = {
	apiKey?: string;
	endpoint?: string;
	model?: string;
};

export type NimbusRecipientFields = {
	name: string;
	address: string;
	landmark?: string | null;
	city: string;
	state: string;
};

type RecipientKey = keyof NimbusRecipientFields;
type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type GeminiOutputItem = { id?: unknown; text?: unknown };
type GeminiResponse = {
	error?: { message?: unknown };
	promptFeedback?: { blockReason?: unknown };
	candidates?: Array<{
		finishReason?: unknown;
		content?: { parts?: Array<{ text?: unknown }> };
	}>;
};

export function containsDevanagari(value: string | null | undefined): boolean {
	return DEVANAGARI.test(value || '');
}

/** Preserve numeric address details while converting Hindi numerals to Nimbus-safe ASCII. */
export function normalizeDevanagariDigits(value: string): string {
	return value.replace(/[\u0966-\u096f]/g, (digit) => String(digit.charCodeAt(0) - 0x0966));
}

function clean(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	return trimmed || undefined;
}

function geminiUrl(config: GeminiTransliterationConfig): string {
	const endpoint = (clean(config.endpoint) || DEFAULT_GEMINI_ENDPOINT).replace(/\/+$/, '');
	const model = clean(config.model) || DEFAULT_GEMINI_MODEL;
	return `${endpoint}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

function geminiError(data: GeminiResponse | null, status: number): string {
	const message = data?.error?.message;
	if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 300);
	return `Gemini transliteration returned HTTP ${status}.`;
}

function responseText(data: GeminiResponse | null): string | null {
	const candidate = data?.candidates?.[0];
	if (!candidate) return null;
	if (candidate.finishReason && candidate.finishReason !== 'STOP') return null;
	const text = (candidate.content?.parts || [])
		.map((part) => typeof part.text === 'string' ? part.text : '')
		.join('')
		.trim();
	return text || null;
}

function normalizedFields(fields: NimbusRecipientFields): NimbusRecipientFields {
	return {
		name: normalizeDevanagariDigits(fields.name),
		address: normalizeDevanagariDigits(fields.address),
		landmark: fields.landmark == null ? fields.landmark : normalizeDevanagariDigits(fields.landmark),
		city: normalizeDevanagariDigits(fields.city),
		state: normalizeDevanagariDigits(fields.state),
	};
}

/**
 * Converts only Devanagari script to Latin script for NimbusPost. Existing
 * Latin text, numbers and punctuation never enter Gemini and are reassembled
 * byte-for-byte around the converted spans.
 */
export async function transliterateHindiForNimbus(
	fields: NimbusRecipientFields,
	config: GeminiTransliterationConfig,
	fetchImpl: FetchLike = fetch,
): Promise<NimbusRecipientFields> {
	const normalized = normalizedFields(fields);
	const keys: RecipientKey[] = ['name', 'address', 'landmark', 'city', 'state'];
	const spans: Array<{ id: string; text: string }> = [];
	for (const key of keys) {
		const value = normalized[key];
		if (typeof value !== 'string') continue;
		for (const match of value.matchAll(DEVANAGARI_SPAN)) {
			spans.push({ id: `s${spans.length}`, text: match[0] });
		}
	}
	if (!spans.length) return normalized;
	if (spans.length > MAX_SPANS) throw new Error('Hindi address contains too many separate words for safe automatic transliteration.');

	const apiKey = clean(config.apiKey);
	if (!apiKey) {
		throw new Error('Hindi address detected, but Gemini transliteration is not configured. Add GEMINI_API_KEY and retry this Nimbus push.');
	}

	const allowedIds = spans.map((span) => span.id);
	const requestBody = {
		systemInstruction: {
			parts: [{
				text: [
					'You are a deterministic Devanagari-to-Latin transliterator for Indian postal addresses.',
					'Transliterate script only. Never translate meaning into English.',
					'Preserve pronunciation. Return every input id exactly once and no additional ids.',
					'Examples: मकान becomes makan; गली becomes gali; मार्ग becomes marg, not road.',
				].join(' '),
			}],
		},
		contents: [{
			role: 'user',
			parts: [{ text: JSON.stringify({ items: spans }) }],
		}],
		generationConfig: {
			thinkingConfig: { thinkingLevel: 'minimal' },
			maxOutputTokens: Math.min(2_048, 192 + spans.length * 32),
			responseMimeType: 'application/json',
			responseSchema: {
				type: 'OBJECT',
				properties: {
					items: {
						type: 'ARRAY',
						minItems: spans.length,
						maxItems: spans.length,
						items: {
							type: 'OBJECT',
							properties: {
								id: { type: 'STRING', enum: allowedIds },
								text: { type: 'STRING' },
							},
							required: ['id', 'text'],
						},
					},
				},
				required: ['items'],
			},
		},
	};

	let response: Response;
	try {
		response = await fetchImpl(geminiUrl(config), {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json; charset=UTF-8',
				'x-goog-api-key': apiKey,
			},
			body: JSON.stringify(requestBody),
			signal: AbortSignal.timeout(8_000),
		});
	} catch (error) {
		const detail = error instanceof Error ? error.message : 'network request failed';
		throw new Error(`Gemini transliteration could not be reached: ${detail}`);
	}

	const data = await response.json().catch(() => null) as GeminiResponse | null;
	if (!response.ok) throw new Error(geminiError(data, response.status));
	const text = responseText(data);
	if (!text) {
		const blocked = data?.promptFeedback?.blockReason;
		throw new Error(typeof blocked === 'string'
			? `Gemini transliteration was blocked (${blocked}). Nimbus push requires manual review.`
			: 'Gemini transliteration returned no complete response.');
	}

	let parsed: { items?: GeminiOutputItem[] };
	try {
		parsed = JSON.parse(text) as { items?: GeminiOutputItem[] };
	} catch {
		throw new Error('Gemini transliteration returned invalid JSON.');
	}
	if (!Array.isArray(parsed.items) || parsed.items.length !== spans.length) {
		throw new Error('Gemini transliteration returned an incomplete response.');
	}

	const convertedSpans = new Map<string, string>();
	const expected = new Set(allowedIds);
	for (const item of parsed.items) {
		if (typeof item.id !== 'string' || !expected.has(item.id) || convertedSpans.has(item.id)) {
			throw new Error('Gemini transliteration returned unexpected or duplicate fields.');
		}
		if (typeof item.text !== 'string' || !item.text.trim()) {
			throw new Error('Gemini transliteration returned an empty word.');
		}
		const safeOutput = normalizeDevanagariDigits(item.text).trim();
		const original = spans[Number(item.id.slice(1))]?.text || '';
		if (containsDevanagari(safeOutput)) {
			throw new Error('Gemini transliteration left Hindi characters; manual review is required.');
		}
		if (/\d/.test(safeOutput) || safeOutput.length > original.length * 4 + 16) {
			throw new Error('Gemini transliteration returned an unsafe word; manual review is required.');
		}
		convertedSpans.set(item.id, safeOutput);
	}
	if (convertedSpans.size !== spans.length) throw new Error('Gemini transliteration omitted required words.');

	const converted: NimbusRecipientFields = { ...normalized };
	let spanIndex = 0;
	for (const key of keys) {
		const value = normalized[key];
		if (typeof value !== 'string') continue;
		const replaced = value.replace(DEVANAGARI_SPAN, () => convertedSpans.get(`s${spanIndex++}`) || '');
		if (containsDevanagari(replaced)) throw new Error('Gemini transliteration was incomplete; manual review is required.');
		if (key === 'landmark') converted.landmark = replaced;
		else converted[key] = replaced;
	}
	return converted;
}
