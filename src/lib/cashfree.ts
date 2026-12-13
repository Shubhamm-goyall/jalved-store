import { env } from 'cloudflare:workers';

export const CASHFREE_DEFAULT_API_VERSION = '2025-01-01';

type CashfreeRuntimeEnv = typeof env & {
	CASHFREE_APP_ID?: string;
	CASHFREE_SECRET_KEY?: string;
	CASHFREE_MODE?: string;
	CASHFREE_API_VERSION?: string;
};

export type CashfreeMode = 'sandbox' | 'production';
export type CashfreeOrder = {
	cf_order_id?: string;
	order_id?: string;
	order_amount?: number;
	order_currency?: string;
	order_status?: string;
	payment_session_id?: string;
};
export type CashfreeResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

function clean(value: unknown, max = 500): string {
	return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function cashfreeConfig(runtimeEnv: CashfreeRuntimeEnv = env as CashfreeRuntimeEnv) {
	const mode: CashfreeMode = clean(runtimeEnv.CASHFREE_MODE).toLowerCase() === 'sandbox' ? 'sandbox' : 'production';
	return {
		appId: clean(runtimeEnv.CASHFREE_APP_ID, 300),
		secretKey: clean(runtimeEnv.CASHFREE_SECRET_KEY, 500),
		mode,
		apiVersion: clean(runtimeEnv.CASHFREE_API_VERSION, 20) || CASHFREE_DEFAULT_API_VERSION,
		baseUrl: mode === 'sandbox' ? 'https://sandbox.cashfree.com/pg' : 'https://api.cashfree.com/pg',
	};
}

export function cashfreeConfigured(runtimeEnv: CashfreeRuntimeEnv = env as CashfreeRuntimeEnv): boolean {
	const config = cashfreeConfig(runtimeEnv);
	return !!config.appId && !!config.secretKey;
}

function cashfreeError(data: unknown, status: number): string {
	if (data && typeof data === 'object') {
		const row = data as Record<string, unknown>;
		const message = clean(row.message || row.error_description || row.type, 400);
		if (message) return message;
	}
	return `Cashfree returned HTTP ${status}.`;
}

async function cashfreeRequest<T>(
	path: string,
	init: RequestInit,
	options: { requestId: string; idempotencyKey?: string; timeoutMs?: number },
	runtimeEnv: CashfreeRuntimeEnv = env as CashfreeRuntimeEnv,
): Promise<CashfreeResult<T>> {
	const config = cashfreeConfig(runtimeEnv);
	if (!config.appId || !config.secretKey) return { ok: false, error: 'Cashfree credentials are not configured.' };
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 8_000);
	try {
		const response = await fetch(`${config.baseUrl}${path}`, {
			...init,
			signal: controller.signal,
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				'x-api-version': config.apiVersion,
				'x-client-id': config.appId,
				'x-client-secret': config.secretKey,
				'x-request-id': options.requestId,
				...(options.idempotencyKey ? { 'x-idempotency-key': options.idempotencyKey } : {}),
				...(init.headers || {}),
			},
		});
		const data = await response.json().catch(() => null);
		if (!response.ok) return { ok: false, status: response.status, error: cashfreeError(data, response.status) };
		return { ok: true, data: data as T };
	} catch (error) {
		return {
			ok: false,
			error: error instanceof DOMException && error.name === 'AbortError'
				? 'Cashfree did not respond in time. Please try again.'
				: error instanceof Error ? error.message.slice(0, 400) : 'Cashfree request failed.',
		};
	} finally {
		clearTimeout(timeout);
	}
}

function retryableCashfreeFailure(result: CashfreeResult<unknown>): boolean {
	if (result.ok) return false;
	// No HTTP status means a timeout/DNS/connection failure. A repeated create
	// uses the same Cashfree idempotency key, so it is safe even when the first
	// request reached Cashfree but its response was lost on the way back.
	return !result.status || result.status === 408 || result.status === 425 || result.status === 429 || result.status >= 500;
}

export async function createCashfreePaymentOrder(args: {
	orderId: string;
	amount: number;
	phone: string;
	name: string;
	email?: string;
	returnUrl: string;
	notifyUrl: string;
	idempotencyKey: string;
}, runtimeEnv: CashfreeRuntimeEnv = env as CashfreeRuntimeEnv): Promise<CashfreeResult<CashfreeOrder>> {
	const body = JSON.stringify({
		order_id: args.orderId,
		order_amount: Number(args.amount.toFixed(2)),
		order_currency: 'INR',
		customer_details: {
			customer_id: `customer_${args.orderId}`,
			customer_name: args.name.slice(0, 100),
			customer_phone: args.phone,
			...(args.email ? { customer_email: args.email.slice(0, 254) } : {}),
		},
		order_meta: { return_url: args.returnUrl, notify_url: args.notifyUrl },
		order_note: 'JalVed Store prepaid order',
	});
	let last: CashfreeResult<CashfreeOrder> = { ok: false, error: 'Cashfree request failed.' };
	for (let attempt = 0; attempt < 2; attempt += 1) {
		last = await cashfreeRequest<CashfreeOrder>('/orders', {
			method: 'POST',
			body,
		}, {
			requestId: attempt === 0 ? args.orderId : `${args.orderId}-retry`,
			idempotencyKey: args.idempotencyKey,
			timeoutMs: attempt === 0 ? 9_000 : 13_000,
		}, runtimeEnv);
		if (last.ok || !retryableCashfreeFailure(last) || attempt === 1) return last;
		await new Promise((resolve) => setTimeout(resolve, 400));
	}
	return last;
}

export async function fetchCashfreeOrder(
	orderId: string,
	runtimeEnv: CashfreeRuntimeEnv = env as CashfreeRuntimeEnv,
): Promise<CashfreeResult<CashfreeOrder>> {
	return cashfreeRequest<CashfreeOrder>(`/orders/${encodeURIComponent(orderId)}`, { method: 'GET' }, { requestId: `status-${orderId}` }, runtimeEnv);
}
