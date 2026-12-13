import type { CreateOpts, OrderPayload } from './orders';

export const OUTAGE_LEDGER_PREFIX = 'outage-order:v1:';
export const OUTAGE_LEDGER_TTL_SECONDS = 7 * 24 * 60 * 60;

export type QueueCreateOpts = Pick<
	CreateOpts,
	'ip' | 'userAgent' | 'paymentStatus' | 'pushNimbus' | 'paymentProvider' | 'paymentReference' | 'paymentGatewayId' | 'payuTxnId' | 'purchaseEventId'
>;

export type OrderOutageRecord = {
	version: 1;
	kind: 'cod' | 'cashfree';
	reference: string;
	state: 'queued' | 'payment_pending' | 'paid_queued' | 'failed';
	createdAt: string;
	updatedAt: string;
	lastQueuedAt: string;
	queueProtected: boolean;
	payload: OrderPayload;
	opts?: QueueCreateOpts;
	amount?: number;
	providerPaymentId?: string;
	metaPurchaseSentAt?: string;
	lastError?: string;
};

export type OutageLedgerEnv = {
	ORDER_OUTAGE_LEDGER?: KVNamespace;
};

function namespace(runtimeEnv: OutageLedgerEnv): KVNamespace {
	if (!runtimeEnv.ORDER_OUTAGE_LEDGER) throw new Error('Order outage ledger is not configured.');
	return runtimeEnv.ORDER_OUTAGE_LEDGER;
}

export function outageRecordKey(kind: OrderOutageRecord['kind'], reference: string): string {
	return `${OUTAGE_LEDGER_PREFIX}${kind}:${reference}`;
}

async function putRecord(record: OrderOutageRecord, runtimeEnv: OutageLedgerEnv): Promise<void> {
	await namespace(runtimeEnv).put(outageRecordKey(record.kind, record.reference), JSON.stringify(record), {
		expirationTtl: OUTAGE_LEDGER_TTL_SECONDS,
		metadata: {
			kind: record.kind,
			state: record.state,
			queueProtected: record.queueProtected,
			lastQueuedAt: record.lastQueuedAt,
		},
	});
}

export async function preserveCodOutageOrder(
	reference: string,
	payload: OrderPayload,
	opts: QueueCreateOpts,
	runtimeEnv: OutageLedgerEnv,
): Promise<OrderOutageRecord> {
	const now = new Date().toISOString();
	const record: OrderOutageRecord = {
		version: 1,
		kind: 'cod',
		reference,
		state: 'queued',
		createdAt: now,
		updatedAt: now,
		lastQueuedAt: now,
		queueProtected: true,
		payload,
		opts,
	};
	await putRecord(record, runtimeEnv);
	return record;
}

export async function preserveCashfreeOutageOrder(
	args: { orderId: string; payloadJson: string; amount: number; queueProtected?: boolean },
	runtimeEnv: OutageLedgerEnv,
): Promise<OrderOutageRecord> {
	const parsed = JSON.parse(args.payloadJson) as OrderPayload & { _ip?: string | null; _ua?: string | null };
	const payload: OrderPayload = { ...parsed };
	delete (payload as OrderPayload & { _ip?: string | null })._ip;
	delete (payload as OrderPayload & { _ua?: string | null })._ua;
	const now = new Date().toISOString();
	const record: OrderOutageRecord = {
		version: 1,
		kind: 'cashfree',
		reference: args.orderId,
		state: 'payment_pending',
		createdAt: now,
		updatedAt: now,
		lastQueuedAt: now,
		queueProtected: args.queueProtected === true,
		payload,
		opts: {
			ip: parsed._ip || null,
			userAgent: parsed._ua || null,
			paymentStatus: 'paid',
			pushNimbus: true,
			paymentProvider: 'cashfree',
			paymentReference: args.orderId,
			purchaseEventId: cashfreePurchaseEventId(args.orderId),
		},
		amount: args.amount,
	};
	await putRecord(record, runtimeEnv);
	return record;
}

export async function getOutageOrder(
	kind: OrderOutageRecord['kind'],
	reference: string,
	runtimeEnv: OutageLedgerEnv,
): Promise<OrderOutageRecord | null> {
	const record = await namespace(runtimeEnv).get<OrderOutageRecord>(outageRecordKey(kind, reference), 'json');
	return record?.version === 1 && record.kind === kind && record.reference === reference ? record : null;
}

export async function updateOutageOrder(
	kind: OrderOutageRecord['kind'],
	reference: string,
	updates: Partial<Pick<OrderOutageRecord, 'state' | 'providerPaymentId' | 'metaPurchaseSentAt' | 'lastError' | 'lastQueuedAt' | 'queueProtected'>>,
	runtimeEnv: OutageLedgerEnv,
): Promise<OrderOutageRecord | null> {
	const current = await getOutageOrder(kind, reference, runtimeEnv);
	if (!current) return null;
	const next = { ...current, ...updates, updatedAt: new Date().toISOString() };
	await putRecord(next, runtimeEnv);
	return next;
}

export async function removeOutageOrder(
	kind: OrderOutageRecord['kind'],
	reference: string,
	runtimeEnv: OutageLedgerEnv,
): Promise<void> {
	await namespace(runtimeEnv).delete(outageRecordKey(kind, reference));
}

export function cashfreePurchaseEventId(orderId: string): string {
	return `jalveda:purchase:cashfree:${orderId}`;
}

export function outageOrderTotal(record: OrderOutageRecord): number {
	if (record.kind === 'cashfree' && Number.isFinite(record.amount)) return Number(record.amount);
	return record.payload.items.reduce((total, item) => total + item.price * item.qty, 0);
}
