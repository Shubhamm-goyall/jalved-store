import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getCatalog } from '../../../lib/catalog';
import {
	deleteNimbusAccount,
	importLegacyNimbusAccount,
	listNimbusAccounts,
	ownerAudit,
	replaceNimbusProductRoutes,
	resolveLegacyNimbusCreds,
	resolveNimbusAccountById,
	resolveNimbusWebhookSecretForAccount,
	saveNimbusAccount,
} from '../../../lib/nimbus-accounts';
import { fetchNimbusWarehouses } from '../../../lib/nimbus';
import { nimbusHmacBase64 } from '../../../lib/nimbus-webhook';
import { verifyOwnerSession } from '../../../lib/owner-auth';

export const prerender = false;

const text = (form: FormData, key: string) => String(form.get(key) || '').trim();

async function signedWebhookTest(accountId: string): Promise<{ ok: boolean; status: number; message: string }> {
	const secret = await resolveNimbusWebhookSecretForAccount(accountId);
	if (!secret) throw new Error('Save a webhook secret for this account first.');
	const payload = JSON.stringify({
		order_number: 'JV-WEBHOOK-TEST',
		awb_number: `JVTEST${Date.now()}`,
		status: 'in transit',
		event_time: new Date().toISOString().replace('T', ' ').slice(0, 19),
	});
	const signature = await nimbusHmacBase64(secret, new TextEncoder().encode(payload));
	const origin = (env as typeof env & { PUBLIC_STORE_ORIGIN?: string }).PUBLIC_STORE_ORIGIN || 'https://jalveda.store';
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 4_000);
	try {
		const response = await fetch(
			`${origin.replace(/\/$/, '')}/api/nimbus/account-webhook/${encodeURIComponent(accountId)}`,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'X-Hmac-SHA256': signature },
				body: payload,
				redirect: 'manual',
				signal: controller.signal,
			},
		);
		const result = await response.json().catch(() => null) as Record<string, unknown> | null;
		const ok = response.status === 200 && result?.ok === true && result.matched === false;
		return {
			ok,
			status: response.status,
			message: ok
				? 'Signed webhook accepted with 200 OK and no production order write.'
				: 'Webhook self-test did not receive the expected acknowledgement.',
		};
	} finally {
		clearTimeout(timeout);
	}
}

export const POST: APIRoute = async ({ request }) => {
	const session = await verifyOwnerSession(request);
	if (!session) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
	let form: FormData;
	try { form = await request.formData(); }
	catch { return Response.json({ ok: false, error: 'Bad request.' }, { status: 400 }); }
	const action = text(form, 'action');
	let target: string | null = text(form, 'account_id') || null;
	try {
		if (action === 'fetch-warehouses') {
			const apiKey = text(form, 'api_key');
			const result = await fetchNimbusWarehouses(apiKey || undefined, target || undefined);
			if (!result.ok) throw new Error(result.error || 'Nimbus connection failed.');
			return Response.json({ ok: true, warehouses: result.warehouses || [] });
		}

		if (action === 'test-account') {
			if (!target) throw new Error('Choose a Nimbus account.');
			const result = await fetchNimbusWarehouses(undefined, target);
			if (!result.ok) throw new Error(result.error || 'Nimbus connection failed.');
			await ownerAudit(session.subject, action, target, `${result.warehouses?.length || 0} warehouses visible`, true);
			return Response.json({ ok: true, warehouses: result.warehouses || [] });
		}

		if (action === 'save-account') {
			const apiKey = text(form, 'api_key');
			const validation = await fetchNimbusWarehouses(apiKey || undefined, target || undefined);
			if (!validation.ok) throw new Error(validation.error || 'Nimbus rejected this API key.');
			const warehouses = validation.warehouses || [];
			const validWarehouseIds = new Set(warehouses.map((warehouse) => warehouse.id));
			const pickup = text(form, 'pickup_warehouse_id');
			const rto = text(form, 'rto_warehouse_id');
			if (!pickup || !validWarehouseIds.has(pickup)) throw new Error('Select a valid pickup warehouse.');
			if (rto && !validWarehouseIds.has(rto)) throw new Error('Select a valid RTO warehouse.');
			const saved = await saveNimbusAccount({
				id: target || undefined,
				name: text(form, 'name'),
				apiKey: apiKey || undefined,
				pickupWarehouseId: pickup,
				rtoWarehouseId: rto,
				webhookSecret: text(form, 'webhook_secret') || undefined,
				isActive: form.get('is_active') === '1',
				isDefault: form.get('is_default') === '1',
			});
			target = saved.id;
			await ownerAudit(session.subject, action, saved.id, `Saved ${saved.name}`, true);
			return Response.json({ ok: true, account: saved });
		}

		if (action === 'import-legacy') {
			const legacy = await resolveLegacyNimbusCreds();
			if (!legacy.apiKey) throw new Error('No existing Nimbus account was found.');
			const validation = await fetchNimbusWarehouses(legacy.apiKey);
			if (!validation.ok) throw new Error(validation.error || 'The existing Nimbus API key is no longer accepted.');
			const saved = await importLegacyNimbusAccount(text(form, 'name') || 'Primary Nimbus account');
			target = saved.id;
			await ownerAudit(session.subject, action, saved.id, `Imported ${saved.name}`, true);
			return Response.json({ ok: true, account: saved });
		}

		if (action === 'delete-account') {
			if (!target) throw new Error('Choose a Nimbus account.');
			await deleteNimbusAccount(target);
			await ownerAudit(session.subject, action, target, 'Deleted unused Nimbus account', true);
			return Response.json({ ok: true });
		}

		if (action === 'save-routes') {
			const raw = text(form, 'routes');
			const parsed = JSON.parse(raw || '{}') as Record<string, unknown>;
			const catalog = await getCatalog();
			const validSlugs = new Set(catalog.map((product) => product.slug));
			const routes: Record<string, string> = {};
			for (const [slug, accountId] of Object.entries(parsed)) {
				if (!validSlugs.has(slug)) throw new Error(`Unknown product route: ${slug}`);
				if (typeof accountId === 'string' && accountId) routes[slug] = accountId;
			}
			await replaceNimbusProductRoutes(routes);
			await ownerAudit(session.subject, action, null, `Saved ${Object.keys(routes).length} product assignments`, true);
			return Response.json({ ok: true, assigned: Object.keys(routes).length });
		}

		if (action === 'test-webhook') {
			if (!target) throw new Error('Choose a Nimbus account.');
			const result = await signedWebhookTest(target);
			await ownerAudit(session.subject, action, target, result.message, result.ok);
			return Response.json(result, { status: result.ok ? 200 : 502 });
		}

		throw new Error('Unknown Nimbus action.');
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Nimbus action failed.';
		await ownerAudit(session.subject, action || 'unknown', target, message, false);
		return Response.json({ ok: false, error: message }, { status: 400 });
	}
};
