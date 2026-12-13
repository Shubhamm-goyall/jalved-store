import { env } from 'cloudflare:workers';

// Store mutations are NEVER performed against the production database from
// Studio. They are proxied to the storefront Worker's existing token-gated
// admin APIs (the single write path stays in jalved-store), using the
// STORE_ADMIN_TOKEN Worker secret. Only the actions enumerated below can be
// invoked — the contract test confines this proxy to this module.

const STORE_ORIGIN = 'https://jalveda.store';

export const STORE_ACTIONS = {
	'nimbus-test': { path: '/api/admin/nimbus-test', method: 'GET' },
	'gemini-transliteration-test': { path: '/api/admin/gemini-transliteration-test', method: 'POST' },
	'nimbus-connect': { path: '/api/admin/nimbus-connect', method: 'POST' },
	'nimbus-settings': { path: '/api/admin/settings', method: 'POST' },
	'nimbus-webhook-test': { path: '/api/admin/nimbus-webhook-test', method: 'POST' },
	'nimbus-backfill': { path: '/api/admin/nimbus-backfill', method: 'POST' },
	'nimbus-retry': { path: '/api/admin/nimbus-retry', method: 'POST' },
	'cashfree-reconcile': { path: '/api/admin/cashfree-reconcile', method: 'POST' },
	'payu-reconcile': { path: '/api/admin/payu-reconcile', method: 'POST' },
	logo: { path: '/api/admin/logo', method: 'POST' },
	'product-create': { path: '/api/admin/products', method: 'POST' },
	'product-publish': { path: '/api/admin/products', method: 'POST' },
	'product-images': { path: '/api/admin/products', method: 'POST' },
	'product-content-images': { path: '/api/admin/catalog-assets', method: 'POST' },
	'product-editor': { path: '/api/admin/product-editor', method: 'POST' },
} as const;

export type StoreAction = keyof typeof STORE_ACTIONS;

export function isStoreAction(value: string): value is StoreAction {
	return Object.hasOwn(STORE_ACTIONS, value);
}

export function storeActionsConfigured(): boolean {
	return !!(env as unknown as { STORE_ADMIN_TOKEN?: string }).STORE_ADMIN_TOKEN;
}

export async function runStoreAction(action: StoreAction, body?: FormData): Promise<{ ok: boolean; status: number; detail: string }> {
	const token = (env as unknown as { STORE_ADMIN_TOKEN?: string }).STORE_ADMIN_TOKEN;
	if (!token) return { ok: false, status: 501, detail: 'STORE_ADMIN_TOKEN secret is not configured on jalved-admin-studio.' };

	const { path, method } = STORE_ACTIONS[action];
	try {
		const response = await fetch(`${STORE_ORIGIN}${path}`, {
			method,
			headers: { Cookie: `jv_admin=${token}` },
			body: method === 'POST' ? body : undefined,
			redirect: 'manual', // settings/logo reply with a 303 back to /admin on success
		});
		const ok = response.ok || response.status === 303 || response.status === 302;
		let detail = `HTTP ${response.status}`;
		if ((response.headers.get('content-type') || '').includes('application/json')) {
			detail = (await response.text()).slice(0, 2000);
		}
		return { ok, status: response.status, detail };
	} catch (error) {
		return { ok: false, status: 502, detail: error instanceof Error ? error.message : 'Store action request failed.' };
	}
}
