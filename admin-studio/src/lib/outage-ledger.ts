import { env } from 'cloudflare:workers';

export type OutageOrder = {
	version: 1;
	kind: 'cod' | 'cashfree';
	reference: string;
	state: 'queued' | 'payment_pending' | 'paid_queued' | 'failed';
	createdAt: string;
	updatedAt: string;
	lastQueuedAt: string;
	queueProtected: boolean;
	payload: {
		name: string;
		phone: string;
		address: string;
		landmark?: string;
		pincode: string;
		city: string;
		state: string;
		items: Array<{ title?: string; slug: string; variant?: string; price: number; qty: number }>;
	};
	amount?: number;
	providerPaymentId?: string;
	metaPurchaseSentAt?: string;
	lastError?: string;
};

type LedgerEnv = typeof env & { ORDER_OUTAGE_LEDGER?: KVNamespace };

export async function getOutageOrders(limit = 100): Promise<OutageOrder[]> {
	const ledger = (env as LedgerEnv).ORDER_OUTAGE_LEDGER;
	if (!ledger) throw new Error('Outage ledger binding is unavailable.');
	const listed = await ledger.list({ prefix: 'outage-order:v1:', limit: Math.max(1, Math.min(500, limit)) });
	const records: OutageOrder[] = [];
	for (let index = 0; index < listed.keys.length; index += 20) {
		const chunk = listed.keys.slice(index, index + 20);
		const values = await Promise.all(chunk.map((key) => ledger.get<OutageOrder>(key.name, 'json')));
		for (const value of values) {
			if (value?.version === 1 && value.queueProtected && (value.kind === 'cod' || value.kind === 'cashfree')) records.push(value);
		}
	}
	return records.sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
}

export function outageOrderAmount(order: OutageOrder): number {
	if (Number.isFinite(order.amount)) return Number(order.amount);
	return order.payload.items.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0), 0);
}
