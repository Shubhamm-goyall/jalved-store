import { env } from 'cloudflare:workers';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const VERSION = 1;

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
	const binary = atob(value);
	return Uint8Array.from(binary, (char) => char.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
}

async function credentialKey(): Promise<CryptoKey> {
	const secret = (env as typeof env & { NIMBUS_CREDENTIAL_KEY?: string }).NIMBUS_CREDENTIAL_KEY?.trim();
	if (!secret || secret.length < 32) {
		throw new Error('NIMBUS_CREDENTIAL_KEY is not configured. Set a random secret of at least 32 characters.');
	}
	const material = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
	return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptOwnerSecret(plainText: string): Promise<string> {
	const value = plainText.trim();
	if (!value) throw new Error('Secret cannot be empty.');
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await credentialKey(), encoder.encode(value));
	return `${VERSION}.${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(encrypted))}`;
}

export async function decryptOwnerSecret(cipherText: string): Promise<string> {
	const [version, ivValue, encryptedValue, ...extra] = cipherText.split('.');
	if (version !== String(VERSION) || !ivValue || !encryptedValue || extra.length) throw new Error('Stored credential format is invalid.');
	try {
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: base64ToBytes(ivValue) },
			await credentialKey(),
			base64ToBytes(encryptedValue),
		);
		return decoder.decode(plain);
	} catch {
		throw new Error('Stored Nimbus credential could not be decrypted.');
	}
}
