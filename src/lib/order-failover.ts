import { env } from 'cloudflare:workers';
import { finalizeCashfreeOrder } from './cashfree-order';
import {
	OUTAGE_LEDGER_PREFIX,
	getOutageOrder,
	preserveCashfreeOutageOrder,
	preserveCodOutageOrder,
	removeOutageOrder,
	updateOutageOrder,
	type OutageLedgerEnv,
	type QueueCreateOpts,
} from './order-outage-ledger';
import { createOrder, type OrderPayload } from './orders';

type CodOrderMessage = {
	version: 1;
	type: 'cod_order';
	reference: string;
	queuedAt: string;
	payload: OrderPayload;
	opts: QueueCreateOpts;
};

type CashfreePendingMessage = {
	version: 1;
	type: 'cashfree_pending';
	queuedAt: string;
	orderId: string;
	payloadJson: string;
	amount: number;
};

type CashfreeFinalizeMessage = {
	version: 1;
	type: 'cashfree_finalize';
	queuedAt: string;
	orderId: string;
};

export type OrderFailoverMessage = CodOrderMessage | CashfreePendingMessage | CashfreeFinalizeMessage;

type FailoverEnv = typeof env & {
	ORDER_FAILOVER_QUEUE?: Queue<OrderFailoverMessage>;
} & OutageLedgerEnv;

function queue(runtimeEnv: FailoverEnv = env as FailoverEnv): Queue<OrderFailoverMessage> {
	if (!runtimeEnv.ORDER_FAILOVER_QUEUE) throw new Error('Order failover queue is not configured.');
	return runtimeEnv.ORDER_FAILOVER_QUEUE;
}

function randomReference(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(6));
	const suffix = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
	return `JVQ${Date.now().toString(36).toUpperCase()}${suffix}`;
}

/**
 * D1-independent COD intake. A successful response from Queue.send means the
 * complete canonical order body has been durably accepted by Cloudflare.
 */
export async function enqueueCodOrder(
	payload: OrderPayload,
	opts: QueueCreateOpts,
	runtimeEnv: FailoverEnv = env as FailoverEnv,
): Promise<{ reference: string }> {
	const reference = randomReference();
	const message: CodOrderMessage = {
		version: 1,
		type: 'cod_order',
		reference,
		queuedAt: new Date().toISOString(),
		payload,
		opts,
	};
	await queue(runtimeEnv).send(message, { contentType: 'json' });
	// Queue is authoritative. Ledger visibility is best-effort for COD so a KV
	// issue can never turn an already accepted order into a customer-facing error.
	try { await preserveCodOutageOrder(reference, payload, opts, runtimeEnv); }
	catch (error) { console.error('[order-failover] COD outage ledger unavailable', error); }
	return { reference };
}

/**
 * Preserve a Cashfree checkout only after Cashfree returned a usable hosted
 * payment session. This prevents a paid customer from depending on D1 being
 * available at the exact moment they start checkout.
 */
export async function enqueueCashfreePending(
	args: { orderId: string; payloadJson: string; amount: number },
	runtimeEnv: FailoverEnv = env as FailoverEnv,
): Promise<void> {
	await queue(runtimeEnv).send({
		version: 1,
		type: 'cashfree_pending',
		queuedAt: new Date().toISOString(),
		orderId: args.orderId,
		payloadJson: args.payloadJson,
		amount: args.amount,
	}, { contentType: 'json' });
	// Unlike COD, a D1-outage payment session is withheld until its exact body is
	// independently readable for Cashfree return verification.
	await preserveCashfreeOutageOrder({ ...args, queueProtected: true }, runtimeEnv);
}

/** Queue a verified Cashfree reference when its webhook/return cannot reach D1. */
export async function enqueueCashfreeFinalize(
	orderId: string,
	runtimeEnv: FailoverEnv = env as FailoverEnv,
): Promise<void> {
	await queue(runtimeEnv).send({
		version: 1,
		type: 'cashfree_finalize',
		queuedAt: new Date().toISOString(),
		orderId,
	}, { contentType: 'json' });
	try {
		await updateOutageOrder('cashfree', orderId, { lastQueuedAt: new Date().toISOString(), queueProtected: true }, runtimeEnv);
	} catch (error) {
		console.error('[order-failover] could not update Cashfree outage ledger', error);
	}
}

function validMessage(message: OrderFailoverMessage): boolean {
	return !!message && message.version === 1 && ['cod_order', 'cashfree_pending', 'cashfree_finalize'].includes(message.type);
}

export function failoverRetryDelaySeconds(attempts: number): number {
	// Fast recovery for short blips, then at most one read every 15 minutes. With
	// 100 retries this spans almost the full 24-hour free-tier retention window
	// without creating a retry/operations spike during a long D1 incident.
	const safeAttempts = Math.max(0, Math.min(5, Math.floor(attempts)));
	return Math.min(900, 30 * (2 ** safeAttempts));
}

async function consumeMessage(message: OrderFailoverMessage, runtimeEnv: FailoverEnv): Promise<void> {
	if (!validMessage(message)) throw new Error('Unsupported order failover message.');
	if (message.type === 'cod_order') {
		await createOrder(message.payload, message.opts);
		try { await removeOutageOrder('cod', message.reference, runtimeEnv); }
		catch (error) { console.error('[order-failover] COD ledger cleanup deferred', error); }
		return;
	}
	if (message.type === 'cashfree_pending') {
		await runtimeEnv.DB.prepare(
			`INSERT INTO pending_payments (txnid,payload,amount,status,provider,updated_at)
			 VALUES (?,?,?,'pending','cashfree',datetime('now'))
			 ON CONFLICT(txnid) DO NOTHING`
		).bind(message.orderId, message.payloadJson, message.amount).run();
		return;
	}

	const result = await finalizeCashfreeOrder(message.orderId);
	if (result.ok) {
		try { await removeOutageOrder('cashfree', message.orderId, runtimeEnv); }
		catch (error) { console.error('[order-failover] Cashfree ledger cleanup deferred', error); }
		return;
	}
	if (result.status === 'active' || result.status === 'failed') return;
	// `missing` can be a harmless ordering race with cashfree_pending; other
	// errors can be transient D1/Cashfree failures. Both must be retried.
	throw new Error(result.error || `Cashfree failover finalize is ${result.status}.`);
}

/**
 * At-least-once consumer. COD's existing one-order-per-identity guard and
 * Cashfree's unique provider reference make repeated delivery idempotent.
 */
export async function consumeOrderFailoverBatch(
	batch: MessageBatch<OrderFailoverMessage>,
	runtimeEnv: FailoverEnv,
): Promise<void> {
	for (const message of batch.messages) {
		try {
			await consumeMessage(message.body, runtimeEnv);
			message.ack();
		} catch (error) {
			console.error('[order-failover] deferred message could not be processed', {
				type: message.body?.type || 'unknown',
				attempts: message.attempts,
				error: error instanceof Error ? error.message : String(error),
			});
			message.retry({ delaySeconds: failoverRetryDelaySeconds(message.attempts) });
		}
	}
}

/**
 * Hourly safety net for an unusually long D1 incident. Queue covers the first
 * day; the seven-day KV copy re-enqueues at most once per 20 hours, keeping
 * operation volume flat instead of polling D1 throughout an outage.
 */
export async function reconcileOutageLedger(runtimeEnv: FailoverEnv): Promise<void> {
	if (!runtimeEnv.ORDER_OUTAGE_LEDGER || !runtimeEnv.ORDER_FAILOVER_QUEUE) return;
	const listed = await runtimeEnv.ORDER_OUTAGE_LEDGER.list<{ queueProtected?: boolean; lastQueuedAt?: string }>({ prefix: OUTAGE_LEDGER_PREFIX, limit: 1000 });
	const now = Date.now();
	for (const key of listed.keys) {
		const match = key.name.match(/^outage-order:v1:(cod|cashfree):(.+)$/);
		if (!match) continue;
		const kind = match[1] as 'cod' | 'cashfree';
		const reference = match[2];
		if (!key.metadata?.queueProtected) continue;
		const listedLastQueued = Date.parse(key.metadata.lastQueuedAt || '');
		if (Number.isFinite(listedLastQueued) && now - listedLastQueued < 20 * 60 * 60 * 1000) continue;
		const record = await getOutageOrder(kind, reference, runtimeEnv);
		if (!record || !record.queueProtected || record.state === 'failed') continue;
		const lastQueued = Date.parse(record.lastQueuedAt || record.createdAt);
		if (Number.isFinite(lastQueued) && now - lastQueued < 20 * 60 * 60 * 1000) continue;
		const queuedAt = new Date(now).toISOString();
		if (record.kind === 'cod' && record.opts) {
			await queue(runtimeEnv).send({
				version: 1,
				type: 'cod_order',
				reference: record.reference,
				queuedAt,
				payload: record.payload,
				opts: record.opts,
			}, { contentType: 'json' });
		} else if (record.kind === 'cashfree') {
			const payloadJson = JSON.stringify({
				...record.payload,
				_ip: record.opts?.ip || null,
				_ua: record.opts?.userAgent || null,
			});
			await queue(runtimeEnv).send({
				version: 1,
				type: 'cashfree_pending',
				queuedAt,
				orderId: record.reference,
				payloadJson,
				amount: Number(record.amount || 0),
			}, { contentType: 'json' });
			if (record.state === 'paid_queued') {
				await queue(runtimeEnv).send({ version: 1, type: 'cashfree_finalize', queuedAt, orderId: record.reference }, { contentType: 'json' });
			}
		}
		await updateOutageOrder(record.kind, record.reference, { lastQueuedAt: queuedAt }, runtimeEnv);
	}
}
