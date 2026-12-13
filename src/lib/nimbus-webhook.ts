export const NIMBUS_WEBHOOK_MAX_BYTES = 16 * 1024;

export type NimbusFulfillmentStatus = 'pending' | 'confirmed' | 'in_transit' | 'delivered' | 'cancelled' | 'rto';

export type NimbusReferences = {
	orderNumber?: string;
	orderId?: string;
	shipmentId?: string;
	awb?: string;
	id?: string;
};

function cleanReference(value: unknown): string | undefined {
	if (typeof value !== 'string' && typeof value !== 'number') return undefined;
	const cleaned = String(value).trim().slice(0, 120);
	return cleaned || undefined;
}

/** Extracts order/AWB identifiers from both flat webhook bodies and nested API responses. */
export function extractNimbusReferences(value: unknown): NimbusReferences {
	const found: NimbusReferences = {};
	let visited = 0;

	const visit = (candidate: unknown, depth: number) => {
		if (depth > 5 || visited++ > 100 || candidate == null) return;
		if (Array.isArray(candidate)) {
			for (const item of candidate.slice(0, 20)) visit(item, depth + 1);
			return;
		}
		if (typeof candidate !== 'object') return;

		const row = candidate as Record<string, unknown>;
		for (const [rawKey, rawValue] of Object.entries(row)) {
			const key = rawKey.toLowerCase();
			const reference = cleanReference(rawValue);
			if (reference) {
				if (!found.orderNumber && ['order_number', 'order_no', 'channel_order_number', 'reference_number'].includes(key)) found.orderNumber = reference;
				else if (!found.orderId && ['order_id', 'nimbus_order_id'].includes(key)) found.orderId = reference;
				else if (!found.shipmentId && ['shipment_id', 'nimbus_shipment_id'].includes(key)) found.shipmentId = reference;
				else if (!found.awb && ['awb', 'awb_number', 'awb_no'].includes(key)) found.awb = reference;
				else if (!found.id && key === 'id') found.id = reference;
			}
		}
		for (const rawValue of Object.values(row)) {
			if (rawValue && typeof rawValue === 'object') visit(rawValue, depth + 1);
		}
	};

	visit(value, 0);
	return found;
}

/** Nimbus uses both human-readable labels and short tracking codes. */
export function normalizeNimbusStatus(raw: unknown): NimbusFulfillmentStatus | null {
	if (typeof raw !== 'string' && typeof raw !== 'number') return null;
	const status = String(raw).trim().toLowerCase();
	if (!status) return null;

	const code = status.toUpperCase();
	if (code === 'DL') return 'delivered';
	if (['RT', 'RT-IT', 'RT-DL'].includes(code)) return 'rto';
	if (['IT', 'EX', 'OFD'].includes(code)) return 'in_transit';
	if (code === 'PP') return 'confirmed';

	// Return/RTO must be checked before "delivered" because Nimbus may say
	// "RTO delivered", which is not a customer delivery.
	if (status.includes('rto') || status.includes('return')) return 'rto';
	if (status.includes('cancel')) return 'cancelled';
	if (status.includes('undeliver') || status.includes('not delivered')) return 'in_transit';
	if (status.includes('deliver')) return 'delivered';
	if (status.includes('transit') || status.includes('ship') || status.includes('dispatch') || status.includes('out for') || status.includes('exception')) return 'in_transit';
	if (status.includes('confirm') || status.includes('book') || status.includes('manifest') || status.includes('pickup') || status.includes('picked')) return 'confirmed';
	if (status.includes('pending') || status.includes('new')) return 'pending';
	return null;
}

export function normalizeNimbusEventTime(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const value = raw.trim();
	if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?$/.test(value)) return null;
	return value.slice(0, 40);
}

function eventMillis(value: string | null | undefined): number | null {
	if (!value) return null;
	const normalized = value.includes('T') ? value : value.replace(' ', 'T');
	const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(normalized);
	const millis = Date.parse(hasZone ? normalized : `${normalized}+05:30`);
	return Number.isFinite(millis) ? millis : null;
}

/** Prevents duplicate writes, stale regressions, and changes away from a terminal state. */
export function shouldApplyNimbusStatus(
	current: NimbusFulfillmentStatus,
	incoming: NimbusFulfillmentStatus,
	currentEventTime?: string | null,
	incomingEventTime?: string | null,
): boolean {
	if (current === incoming) return false;
	const terminal = new Set<NimbusFulfillmentStatus>(['delivered', 'cancelled', 'rto']);
	if (terminal.has(current)) return false;
	if (terminal.has(incoming)) return true;

	const currentMillis = eventMillis(currentEventTime);
	const incomingMillis = eventMillis(incomingEventTime);
	if (currentMillis != null && incomingMillis != null && incomingMillis <= currentMillis) return false;

	const rank: Record<NimbusFulfillmentStatus, number> = {
		pending: 0,
		confirmed: 1,
		in_transit: 2,
		delivered: 3,
		cancelled: 3,
		rto: 3,
	};
	return rank[incoming] > rank[current];
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

export async function nimbusHmacBase64(secret: string, body: ArrayBuffer | Uint8Array): Promise<string> {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	);
	const signature = await crypto.subtle.sign('HMAC', key, new Uint8Array(body));
	return bytesToBase64(new Uint8Array(signature));
}

/** Constant-time string compare so timing never leaks how much of a secret matched. */
export function safeEqual(left: string, right: string): boolean {
	const length = Math.max(left.length, right.length);
	let difference = left.length ^ right.length;
	for (let index = 0; index < length; index++) {
		difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
	}
	return difference === 0;
}

export async function verifyNimbusHmac(secret: string, body: ArrayBuffer | Uint8Array, received: string | null): Promise<boolean> {
	if (!secret || !received) return false;
	const expected = await nimbusHmacBase64(secret, body);
	return safeEqual(expected, received.trim());
}
