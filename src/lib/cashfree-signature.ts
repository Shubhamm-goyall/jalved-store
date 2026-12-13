const encoder = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function constantTimeEqual(left: string, right: string): boolean {
	const a = encoder.encode(left);
	const b = encoder.encode(right);
	let mismatch = a.length ^ b.length;
	const size = Math.max(a.length, b.length);
	for (let i = 0; i < size; i++) mismatch |= (a[i] || 0) ^ (b[i] || 0);
	return mismatch === 0;
}

/** Cashfree signs the exact timestamp + raw body bytes with the PG secret. */
export async function cashfreeWebhookSignature(timestamp: string, rawBody: string, secret: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	);
	const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(timestamp + rawBody));
	return toBase64(new Uint8Array(signature));
}

export function cashfreeWebhookTimestampIsFresh(timestamp: string, now = Date.now(), maxAgeMs = 5 * 60_000): boolean {
	if (!/^\d{13}$/.test(timestamp)) return false;
	const sentAt = Number(timestamp);
	return Number.isFinite(sentAt) && Math.abs(now - sentAt) <= maxAgeMs;
}

export async function verifyCashfreeWebhookSignature(args: {
	timestamp: string;
	rawBody: string;
	signature: string;
	secret: string;
}): Promise<boolean> {
	if (!args.timestamp || !args.rawBody || !args.signature || !args.secret) return false;
	const expected = await cashfreeWebhookSignature(args.timestamp, args.rawBody, args.secret);
	return constantTimeEqual(expected, args.signature);
}
