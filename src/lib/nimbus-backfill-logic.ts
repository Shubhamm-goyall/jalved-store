import {
	extractNimbusReferences,
	normalizeNimbusEventTime,
	normalizeNimbusStatus,
	type NimbusFulfillmentStatus,
	type NimbusReferences,
} from './nimbus-webhook.ts';

export type NimbusShipmentCandidate = {
	references: NimbusReferences;
	status: NimbusFulfillmentStatus | null;
	eventTime: string | null;
};

function object(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Finds the documented paginated data array without depending on one wrapper shape. */
export function nimbusListRows(payload: unknown): Record<string, unknown>[] {
	const visit = (value: unknown, depth: number): Record<string, unknown>[] => {
		if (depth > 5) return [];
		if (Array.isArray(value)) return value.filter((row) => object(row)) as Record<string, unknown>[];
		const row = object(value);
		if (!row) return [];
		for (const key of ['data', 'shipments', 'orders', 'results']) {
			if (Array.isArray(row[key])) return (row[key] as unknown[]).filter((item) => object(item)) as Record<string, unknown>[];
		}
		for (const key of ['data', 'result', 'response']) {
			const nested = visit(row[key], depth + 1);
			if (nested.length) return nested;
		}
		return [];
	};
	return visit(payload, 0);
}

export function nimbusListLastPage(payload: unknown): number | null {
	const visit = (value: unknown, depth: number): number | null => {
		if (depth > 5) return null;
		const row = object(value);
		if (!row) return null;
		for (const key of ['last_page', 'lastPage', 'total_pages', 'totalPages']) {
			const number = Number(row[key]);
			if (Number.isInteger(number) && number > 0) return number;
		}
		for (const key of ['data', 'meta', 'pagination', 'result', 'response']) {
			const nested = visit(row[key], depth + 1);
			if (nested != null) return nested;
		}
		return null;
	};
	return visit(payload, 0);
}

function readDeep(value: unknown, keys: string[], depth = 0): unknown {
	if (depth > 4) return undefined;
	const row = object(value);
	if (!row) return undefined;
	for (const key of keys) if (row[key] !== undefined && row[key] !== null && row[key] !== '') return row[key];
	for (const key of ['shipment', 'tracking', 'tracking_data', 'order', 'data']) {
		const nested = readDeep(row[key], keys, depth + 1);
		if (nested !== undefined) return nested;
	}
	return undefined;
}

export function nimbusShipmentCandidate(row: Record<string, unknown>): NimbusShipmentCandidate {
	const references = extractNimbusReferences(row);
	if (!references.shipmentId && references.id) references.shipmentId = references.id;
	const rawStatus = readDeep(row, ['status_code', 'current_status_code', 'current_status', 'shipment_status', 'tracking_status', 'status']);
	const rawTime = readDeep(row, ['event_time', 'status_updated_at', 'updated_at', 'event_at']);
	return {
		references,
		status: normalizeNimbusStatus(rawStatus),
		eventTime: normalizeNimbusEventTime(rawTime),
	};
}

function statusRank(status: NimbusFulfillmentStatus | null): number {
	if (!status) return -1;
	if (['delivered', 'cancelled', 'rto'].includes(status)) return 3;
	if (status === 'in_transit') return 2;
	if (status === 'confirmed') return 1;
	return 0;
}

export function preferNimbusCandidate(current: NimbusShipmentCandidate, incoming: NimbusShipmentCandidate): NimbusShipmentCandidate {
	// The BPO address-edit flow cancels the original booking and recreates it
	// under the SAME order number, so a duplicated order number pairs a
	// cancelled row with its live replacement. The live (recognized,
	// non-cancelled) row is the journey that actually ships — it must always
	// outrank the cancelled sibling, whatever the event times or status ranks
	// say (GET /orders rows often carry no timestamps at all).
	const currentLive = !!current.status && current.status !== 'cancelled';
	const incomingLive = !!incoming.status && incoming.status !== 'cancelled';
	if (current.status === 'cancelled' && incomingLive) return incoming;
	if (incoming.status === 'cancelled' && currentLive) return current;
	if (current.eventTime && incoming.eventTime && incoming.eventTime !== current.eventTime) {
		return incoming.eventTime > current.eventTime ? incoming : current;
	}
	return statusRank(incoming.status) > statusRank(current.status) ? incoming : current;
}
