import { env } from 'cloudflare:workers';
import { resolveNimbusWebhookSecretForAccount } from './nimbus-accounts';

/** D1 is the Admin Studio-managed source; the Worker secret remains a fallback. */
export async function resolveNimbusWebhookSecret(accountId?: string): Promise<string | undefined> {
	if (accountId) return resolveNimbusWebhookSecretForAccount(accountId);
	let saved = '';
	try {
		const row = await env.DB.prepare(`SELECT value FROM settings WHERE key='nimbus_webhook_secret' LIMIT 1`).first<{ value: string }>();
		saved = row?.value?.trim() || '';
	} catch {
		/* The environment fallback keeps older deployments usable during migration. */
	}
	const fallback = (env as typeof env & { NIMBUS_WEBHOOK_SECRET?: string }).NIMBUS_WEBHOOK_SECRET?.trim() || '';
	return saved || fallback || undefined;
}
