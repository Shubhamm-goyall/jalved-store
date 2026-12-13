import { env } from 'cloudflare:workers';
import { decryptOwnerSecret, encryptOwnerSecret } from './secret-box';

export type NimbusCreds = {
	apiKey?: string;
	pickupWarehouseId?: string;
	rtoWarehouseId?: string;
};

export type NimbusAccountSummary = {
	id: string;
	name: string;
	pickupWarehouseId?: string;
	rtoWarehouseId?: string;
	isActive: boolean;
	isDefault: boolean;
	hasApiKey: boolean;
	hasWebhookSecret: boolean;
	createdAt: string;
	updatedAt: string;
};

export type ResolvedNimbusAccount = NimbusCreds & {
	id?: string;
	name: string;
	legacy: boolean;
};

type AccountRow = {
	id: string;
	name: string;
	api_key_ciphertext: string;
	pickup_warehouse_id: string | null;
	rto_warehouse_id: string | null;
	webhook_secret_ciphertext: string | null;
	is_active: number;
	is_default: number;
	created_at: string;
	updated_at: string;
};

const clean = (value: string | null | undefined) => value?.trim() || undefined;

export async function resolveLegacyNimbusCreds(): Promise<NimbusCreds> {
	const runtime = env as typeof env & {
		NIMBUS_API_KEY?: string;
		NIMBUS_PICKUP_WAREHOUSE_ID?: string;
		NIMBUS_RTO_WAREHOUSE_ID?: string;
	};
	const saved: Record<string, string> = {};
	try {
		const rows = await env.DB.prepare(
			`SELECT key,value FROM settings
			 WHERE key IN ('nimbus_api_key','nimbus_pickup_warehouse_id','nimbus_rto_warehouse_id')`
		).all<{ key: string; value: string }>();
		for (const row of rows.results || []) if (row.value) saved[row.key] = row.value;
	} catch {
		// The legacy settings table is optional during a fresh deployment.
	}
	return {
		apiKey: clean(saved.nimbus_api_key || runtime.NIMBUS_API_KEY),
		pickupWarehouseId: clean(saved.nimbus_pickup_warehouse_id || runtime.NIMBUS_PICKUP_WAREHOUSE_ID),
		rtoWarehouseId: clean(saved.nimbus_rto_warehouse_id || runtime.NIMBUS_RTO_WAREHOUSE_ID),
	};
}

function summary(row: AccountRow): NimbusAccountSummary {
	return {
		id: row.id,
		name: row.name,
		pickupWarehouseId: clean(row.pickup_warehouse_id),
		rtoWarehouseId: clean(row.rto_warehouse_id),
		isActive: row.is_active === 1,
		isDefault: row.is_default === 1,
		hasApiKey: !!row.api_key_ciphertext,
		hasWebhookSecret: !!row.webhook_secret_ciphertext,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export async function listNimbusAccounts(): Promise<NimbusAccountSummary[]> {
	try {
		const rows = await env.DB.prepare(
			`SELECT id,name,api_key_ciphertext,pickup_warehouse_id,rto_warehouse_id,
			        webhook_secret_ciphertext,is_active,is_default,created_at,updated_at
			   FROM nimbus_accounts
			  ORDER BY is_default DESC, name COLLATE NOCASE`
		).all<AccountRow>();
		return (rows.results || []).map(summary);
	} catch (error) {
		if (String(error).includes('no such table')) return [];
		throw error;
	}
}

async function accountRow(id: string): Promise<AccountRow | null> {
	return env.DB.prepare(
		`SELECT id,name,api_key_ciphertext,pickup_warehouse_id,rto_warehouse_id,
		        webhook_secret_ciphertext,is_active,is_default,created_at,updated_at
		   FROM nimbus_accounts WHERE id=? LIMIT 1`
	).bind(id).first<AccountRow>();
}

export async function resolveNimbusAccountById(id: string, allowInactive = false): Promise<ResolvedNimbusAccount | null> {
	const row = await accountRow(id);
	if (!row || (!allowInactive && row.is_active !== 1)) return null;
	return {
		id: row.id,
		name: row.name,
		legacy: false,
		apiKey: await decryptOwnerSecret(row.api_key_ciphertext),
		pickupWarehouseId: clean(row.pickup_warehouse_id),
		rtoWarehouseId: clean(row.rto_warehouse_id),
	};
}

export async function resolveNimbusWebhookSecretForAccount(id: string): Promise<string | undefined> {
	const row = await accountRow(id);
	if (!row?.webhook_secret_ciphertext) return undefined;
	return decryptOwnerSecret(row.webhook_secret_ciphertext);
}

export async function resolveDefaultNimbusAccount(): Promise<ResolvedNimbusAccount | null> {
	const row = await env.DB.prepare(
		`SELECT id,name,api_key_ciphertext,pickup_warehouse_id,rto_warehouse_id,
		        webhook_secret_ciphertext,is_active,is_default,created_at,updated_at
		   FROM nimbus_accounts
		  WHERE is_active=1
		  ORDER BY is_default DESC, created_at ASC
		  LIMIT 1`
	).first<AccountRow>();
	if (!row) return null;
	return resolveNimbusAccountById(row.id);
}

export async function resolveNimbusAccountForOrder(
	productSlugs: string[],
	preferredAccountId?: string | null,
): Promise<{ account?: ResolvedNimbusAccount; error?: string }> {
	try {
		if (preferredAccountId) {
			const preferred = await resolveNimbusAccountById(preferredAccountId);
			return preferred
				? { account: preferred }
				: { error: 'The Nimbus account recorded for this order is missing or disabled.' };
		}

		const uniqueSlugs = [...new Set(productSlugs.map((slug) => slug.trim()).filter(Boolean))];
		const defaultAccount = await resolveDefaultNimbusAccount();
		if (uniqueSlugs.length) {
			const placeholders = uniqueSlugs.map(() => '?').join(',');
			const routes = await env.DB.prepare(
				`SELECT product_slug,nimbus_account_id
				   FROM nimbus_product_routes
				  WHERE product_slug IN (${placeholders})`
			).bind(...uniqueSlugs).all<{ product_slug: string; nimbus_account_id: string }>();
			const routeBySlug = new Map((routes.results || []).map((row) => [row.product_slug, row.nimbus_account_id]));
			const selected = new Set<string>();
			for (const slug of uniqueSlugs) {
				selected.add(routeBySlug.get(slug) || defaultAccount?.id || 'legacy');
			}
			if (selected.size > 1) {
				return { error: 'This order contains products assigned to different Nimbus accounts.' };
			}
			if (selected.size === 1) {
				const id = [...selected][0];
				if (id === 'legacy') {
					const legacy = await resolveLegacyNimbusCreds();
					return legacy.apiKey
						? { account: { ...legacy, name: 'Legacy Nimbus account', legacy: true } }
						: { error: 'Nimbus API key is not configured.' };
				}
				const account = await resolveNimbusAccountById(id);
				if (!account) return { error: 'The Nimbus account assigned to this product is disabled or unavailable.' };
				return { account };
			}
		}
		if (defaultAccount) return { account: defaultAccount };
	} catch (error) {
		if (!String(error).includes('no such table')) throw error;
	}

	const legacy = await resolveLegacyNimbusCreds();
	if (!legacy.apiKey) return { error: 'Nimbus API key is not configured.' };
	return { account: { ...legacy, name: 'Legacy Nimbus account', legacy: true } };
}

export async function saveNimbusAccount(input: {
	id?: string;
	name: string;
	apiKey?: string;
	pickupWarehouseId?: string;
	rtoWarehouseId?: string;
	isActive: boolean;
	isDefault: boolean;
	webhookSecret?: string;
}): Promise<NimbusAccountSummary> {
	const name = input.name.trim().slice(0, 80);
	if (!name) throw new Error('Account name is required.');
	const id = input.id?.trim() || `np_${crypto.randomUUID().replaceAll('-', '')}`;
	const existing = input.id ? await accountRow(id) : null;
	if (input.id && !existing) throw new Error('Nimbus account was not found.');
	if (!existing && !input.apiKey?.trim()) throw new Error('API key is required for a new account.');

	const apiKeyCiphertext = input.apiKey?.trim()
		? await encryptOwnerSecret(input.apiKey)
		: existing!.api_key_ciphertext;
	const webhookCiphertext = input.webhookSecret?.trim()
		? await encryptOwnerSecret(input.webhookSecret)
		: existing?.webhook_secret_ciphertext || null;

	const statements: D1PreparedStatement[] = [];
	if (input.isDefault) statements.push(env.DB.prepare(`UPDATE nimbus_accounts SET is_default=0 WHERE is_default=1 AND id<>?`).bind(id));
	statements.push(env.DB.prepare(
		`INSERT INTO nimbus_accounts
		 (id,name,api_key_ciphertext,pickup_warehouse_id,rto_warehouse_id,webhook_secret_ciphertext,is_active,is_default,updated_at)
		 VALUES (?,?,?,?,?,?,?,?,datetime('now'))
		 ON CONFLICT(id) DO UPDATE SET
		   name=excluded.name,
		   api_key_ciphertext=excluded.api_key_ciphertext,
		   pickup_warehouse_id=excluded.pickup_warehouse_id,
		   rto_warehouse_id=excluded.rto_warehouse_id,
		   webhook_secret_ciphertext=excluded.webhook_secret_ciphertext,
		   is_active=excluded.is_active,
		   is_default=excluded.is_default,
		   updated_at=datetime('now')`
	).bind(
		id,
		name,
		apiKeyCiphertext,
		clean(input.pickupWarehouseId) || null,
		clean(input.rtoWarehouseId) || null,
		webhookCiphertext,
		input.isActive ? 1 : 0,
		input.isDefault ? 1 : 0,
	));
	await env.DB.batch(statements);
	const saved = await accountRow(id);
	if (!saved) throw new Error('Nimbus account could not be saved.');
	return summary(saved);
}

export async function importLegacyNimbusAccount(name = 'Primary Nimbus account'): Promise<NimbusAccountSummary> {
	const legacy = await resolveLegacyNimbusCreds();
	if (!legacy.apiKey) throw new Error('No existing Nimbus credentials were found.');
	const accounts = await listNimbusAccounts();
	const runtime = env as typeof env & { NIMBUS_WEBHOOK_SECRET?: string };
	const savedWebhook = await env.DB.prepare(
		`SELECT value FROM settings WHERE key='nimbus_webhook_secret' LIMIT 1`
	).first<{ value: string }>();
	const imported = await saveNimbusAccount({
		name,
		apiKey: legacy.apiKey,
		pickupWarehouseId: legacy.pickupWarehouseId,
		rtoWarehouseId: legacy.rtoWarehouseId,
		webhookSecret: clean(savedWebhook?.value || runtime.NIMBUS_WEBHOOK_SECRET),
		isActive: true,
		isDefault: accounts.length === 0,
	});
	// Orders created by the former single-account integration belong to the
	// imported account. Persist that ownership once so retry/backfill/webhooks
	// never have to guess later.
	await env.DB.batch([
		env.DB.prepare(
			`UPDATE orders
			    SET nimbus_account_id=?
			  WHERE nimbus_account_id IS NULL
			    AND nimbus_status IN ('pushed','failed')`
		).bind(imported.id),
		// The former single-account panel stored these values as ordinary D1
		// settings. Once the encrypted account exists, remove those plaintext
		// copies so there is only one protected source of truth.
		env.DB.prepare(
			`DELETE FROM settings
			  WHERE key IN ('nimbus_api_key','nimbus_pickup_warehouse_id','nimbus_rto_warehouse_id','nimbus_webhook_secret')`
		),
	]);
	return imported;
}

export async function deleteNimbusAccount(id: string): Promise<void> {
	const route = await env.DB.prepare(`SELECT product_slug FROM nimbus_product_routes WHERE nimbus_account_id=? LIMIT 1`).bind(id)
		.first<{ product_slug: string }>();
	if (route) throw new Error(`Remove the product assignment for “${route.product_slug}” first.`);
	const order = await env.DB.prepare(`SELECT order_number FROM orders WHERE nimbus_account_id=? LIMIT 1`).bind(id)
		.first<{ order_number: string }>();
	if (order) throw new Error(`Account is recorded on order ${order.order_number} and cannot be deleted. Disable it instead.`);
	await env.DB.prepare(`DELETE FROM nimbus_accounts WHERE id=?`).bind(id).run();
}

export async function listNimbusProductRoutes(): Promise<Record<string, string>> {
	try {
		const rows = await env.DB.prepare(`SELECT product_slug,nimbus_account_id FROM nimbus_product_routes`)
			.all<{ product_slug: string; nimbus_account_id: string }>();
		return Object.fromEntries((rows.results || []).map((row) => [row.product_slug, row.nimbus_account_id]));
	} catch (error) {
		if (String(error).includes('no such table')) return {};
		throw error;
	}
}

export async function replaceNimbusProductRoutes(routes: Record<string, string>): Promise<void> {
	const accountIds = [...new Set(Object.values(routes).filter(Boolean))];
	if (accountIds.length) {
		const placeholders = accountIds.map(() => '?').join(',');
		const rows = await env.DB.prepare(
			`SELECT id FROM nimbus_accounts WHERE is_active=1 AND id IN (${placeholders})`
		).bind(...accountIds).all<{ id: string }>();
		const valid = new Set((rows.results || []).map((row) => row.id));
		const invalid = accountIds.find((id) => !valid.has(id));
		if (invalid) throw new Error('Every selected Nimbus account must exist and be active.');
	}
	const statements: D1PreparedStatement[] = [env.DB.prepare(`DELETE FROM nimbus_product_routes`)];
	for (const [slug, accountId] of Object.entries(routes)) {
		if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || !accountId) continue;
		statements.push(env.DB.prepare(
			`INSERT INTO nimbus_product_routes(product_slug,nimbus_account_id,updated_at)
			 VALUES (?,?,datetime('now'))`
		).bind(slug, accountId));
	}
	await env.DB.batch(statements);
}

export async function ownerAudit(actor: string, action: string, target: string | null, detail: string, ok: boolean): Promise<void> {
	try {
		await env.DB.prepare(
			`INSERT INTO owner_audit_log(actor,action,target,detail,ok) VALUES (?,?,?,?,?)`
		).bind(actor.slice(0, 80), action.slice(0, 80), target?.slice(0, 120) || null, detail.slice(0, 500), ok ? 1 : 0).run();
	} catch (error) {
		console.error('[owner-audit] write failed', error);
	}
}
