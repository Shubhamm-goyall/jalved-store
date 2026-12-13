import { env } from 'cloudflare:workers';

export type MetaIdentity = {
	phone?: string;
	name?: string;
	city?: string;
	state?: string;
	pincode?: string;
	browserId?: string;
	fbp?: string;
	fbc?: string;
	clientIpAddress?: string | null;
	clientUserAgent?: string | null;
};

export type MetaEventInput = {
	eventName: string;
	eventId: string;
	eventSourceUrl: string;
	eventTime?: number;
	customData?: Record<string, unknown>;
	identity?: MetaIdentity;
};

type MetaEnv = typeof env & {
	META_PIXEL_ID?: string;
	META_CAPI_ACCESS_TOKEN?: string;
	META_GRAPH_API_VERSION?: string;
	META_TEST_EVENT_CODE?: string;
};

export type MetaDeliveryResult = {
	ok: boolean;
	skipped?: 'not_configured' | 'already_sent' | 'in_flight';
	error?: string;
	traceId?: string;
};

const encoder = new TextEncoder();

function clean(value: unknown, max = 255): string {
	return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeText(value: string): string {
	return value
		.normalize('NFKD')
		.toLowerCase()
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^a-z0-9]/g, '');
}

function normalizePhone(value: string): string {
	const digits = value.replace(/\D/g, '');
	if (digits.length === 10) return `91${digits}`;
	if (digits.length === 12 && digits.startsWith('91')) return digits;
	return digits;
}

async function sha256(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hashed(value: string, normalize = normalizeText): Promise<string[] | undefined> {
	const normalized = normalize(value);
	return normalized ? [await sha256(normalized)] : undefined;
}

function validFbp(value: string): string | undefined {
	return /^fb\.1\.\d{10,16}\.[A-Za-z0-9._-]{1,200}$/.test(value) ? value : undefined;
}

function validFbc(value: string): string | undefined {
	return /^fb\.1\.\d{10,16}\.[A-Za-z0-9._-]{1,300}$/.test(value) ? value : undefined;
}

export async function buildMetaUserData(identity: MetaIdentity = {}): Promise<Record<string, unknown>> {
	const nameParts = clean(identity.name).split(/\s+/).filter(Boolean);
	const firstName = nameParts[0] || '';
	const lastName = nameParts.length > 1 ? nameParts.slice(1).join('') : '';
	const userData: Record<string, unknown> = {};

	const phone = await hashed(clean(identity.phone), normalizePhone);
	const fn = await hashed(firstName);
	const ln = await hashed(lastName);
	const ct = await hashed(clean(identity.city));
	const st = await hashed(clean(identity.state));
	const zp = await hashed(clean(identity.pincode));
	const externalId = await hashed(clean(identity.browserId));
	const country = await hashed('in');

	if (phone) userData.ph = phone;
	if (fn) userData.fn = fn;
	if (ln) userData.ln = ln;
	if (ct) userData.ct = ct;
	if (st) userData.st = st;
	if (zp) userData.zp = zp;
	if (externalId) userData.external_id = externalId;
	if (country) userData.country = country;

	const fbp = validFbp(clean(identity.fbp, 255));
	const fbc = validFbc(clean(identity.fbc, 350));
	if (fbp) userData.fbp = fbp;
	if (fbc) userData.fbc = fbc;
	if (clean(identity.clientIpAddress, 100)) userData.client_ip_address = clean(identity.clientIpAddress, 100);
	if (clean(identity.clientUserAgent, 500)) userData.client_user_agent = clean(identity.clientUserAgent, 500);

	return userData;
}

function runtimeConfig(runtimeEnv: MetaEnv) {
	return {
		pixelId: clean(runtimeEnv.META_PIXEL_ID, 40),
		accessToken: clean(runtimeEnv.META_CAPI_ACCESS_TOKEN, 1000),
		apiVersion: clean(runtimeEnv.META_GRAPH_API_VERSION, 20) || 'v24.0',
		testEventCode: clean(runtimeEnv.META_TEST_EVENT_CODE, 100),
	};
}

async function claimAndDeliver(db: D1Database, eventId: string, runtimeEnv: MetaEnv): Promise<MetaDeliveryResult> {
	const config = runtimeConfig(runtimeEnv);
	if (!config.pixelId || !config.accessToken) return { ok: false, skipped: 'not_configured' };

	const claimed = await db
		.prepare(
			`UPDATE meta_events
			 SET status='sending', attempts=attempts+1, updated_at=datetime('now')
			 WHERE event_id=? AND (
			   status IN ('pending','failed') OR
			   (status='sending' AND updated_at < datetime('now','-5 minutes'))
			 )
			 RETURNING payload_json`
		)
		.bind(eventId)
		.first<{ payload_json: string }>();

	if (!claimed) {
		const row = await db.prepare(`SELECT status FROM meta_events WHERE event_id=?`).bind(eventId).first<{ status: string }>();
		return { ok: row?.status === 'sent', skipped: row?.status === 'sent' ? 'already_sent' : 'in_flight' };
	}

	const delivery = await deliverPayload(claimed.payload_json, runtimeEnv);
	if (delivery.ok) {
		await db
			.prepare(`UPDATE meta_events SET status='sent', last_error=NULL, meta_trace_id=?, updated_at=datetime('now') WHERE event_id=?`)
			.bind(clean(delivery.traceId, 200) || null, eventId)
			.run();
		return delivery;
	}

	await db
		.prepare(`UPDATE meta_events SET status='failed', last_error=?, updated_at=datetime('now') WHERE event_id=?`)
		.bind(clean(delivery.error, 500) || 'Meta request failed', eventId)
		.run();
	return delivery;
}

/** Sends an already-hashed event to Meta without touching D1 on success. */
async function deliverPayload(payloadJson: string, runtimeEnv: MetaEnv): Promise<MetaDeliveryResult> {
	const config = runtimeConfig(runtimeEnv);
	if (!config.pixelId || !config.accessToken) return { ok: false, skipped: 'not_configured' };
	let graphPayload: Record<string, unknown>;
	try {
		graphPayload = JSON.parse(payloadJson) as Record<string, unknown>;
	} catch {
		return { ok: false, error: 'Invalid stored payload' };
	}
	if (config.testEventCode) graphPayload.test_event_code = config.testEventCode;

	let lastError = 'Meta request failed';
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const response = await fetch(`https://graph.facebook.com/${config.apiVersion}/${config.pixelId}/events`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${config.accessToken}`,
				},
				body: JSON.stringify(graphPayload),
			});
			const result = (await response.json().catch(() => ({}))) as { fbtrace_id?: string; error?: { message?: string } };
			if (!response.ok) throw new Error(result.error?.message || `Meta HTTP ${response.status}`);
			return { ok: true, traceId: result.fbtrace_id };
		} catch (error) {
			lastError = error instanceof Error ? error.message.slice(0, 500) : 'Meta request failed';
			if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}
	return { ok: false, error: lastError };
}

async function prepareMetaEvent(input: MetaEventInput, runtimeEnv: MetaEnv): Promise<{
	eventId: string;
	eventName: string;
	payloadJson: string;
} | MetaDeliveryResult> {
	const config = runtimeConfig(runtimeEnv);
	if (!config.pixelId || !config.accessToken) return { ok: false, skipped: 'not_configured' };

	const eventId = clean(input.eventId, 200);
	const eventName = clean(input.eventName, 100);
	const sourceUrl = clean(input.eventSourceUrl, 1000);
	if (!eventId || !eventName || !sourceUrl) return { ok: false, error: 'Invalid Meta event' };

	const serverEvent = {
		event_name: eventName,
		event_time: Math.floor(input.eventTime || Date.now() / 1000),
		event_id: eventId,
		event_source_url: sourceUrl,
		action_source: 'website',
		user_data: await buildMetaUserData(input.identity),
		...(input.customData ? { custom_data: input.customData } : {}),
	};
	return { eventId, eventName, payloadJson: JSON.stringify({ data: [serverEvent] }) };
}

async function sendPreparedEvent(
	input: MetaEventInput,
	runtimeEnv: MetaEnv,
	durable: boolean,
): Promise<MetaDeliveryResult> {
	const prepared = await prepareMetaEvent(input, runtimeEnv);
	if ('ok' in prepared) return prepared;
	const { eventId, eventName, payloadJson } = prepared;
	const db = runtimeEnv.DB;

	if (!durable) {
		// Browser events already have a matching Pixel copy and a first-party
		// browser outbox. Deliver CAPI immediately, then consume D1 writes only
		// when both network attempts fail and a server retry is actually needed.
		const delivery = await deliverPayload(payloadJson, runtimeEnv);
		if (!delivery.ok) {
			try {
				await db
					.prepare(
						`INSERT OR IGNORE INTO meta_events
						 (event_id,event_name,payload_json,status,attempts,last_error,updated_at)
						 VALUES (?,?,?,'failed',1,?,datetime('now'))`
					)
					.bind(eventId, eventName, payloadJson, clean(delivery.error, 500) || 'Meta request failed')
					.run();
			} catch (error) {
				console.error('[meta] failed to persist CAPI retry', error);
			}
		}
		return delivery;
	}

	await db
		.prepare(
			`INSERT OR IGNORE INTO meta_events (event_id,event_name,payload_json,status)
			 VALUES (?,?,?,'pending')`
		)
		.bind(eventId, eventName, payloadJson)
		.run();
	return claimAndDeliver(db, eventId, runtimeEnv);
}

/**
 * Browser/noscript CAPI delivery. Successful events use zero D1 writes; only a
 * failed delivery is persisted with the original event ID for later retry.
 */
export async function sendMetaEvent(input: MetaEventInput, runtimeEnv: MetaEnv = env as MetaEnv): Promise<MetaDeliveryResult> {
	return sendPreparedEvent(input, runtimeEnv, false);
}

/** Durable write-before-send path reserved for order-backed Purchase events. */
export async function sendDurableMetaEvent(input: MetaEventInput, runtimeEnv: MetaEnv = env as MetaEnv): Promise<MetaDeliveryResult> {
	return sendPreparedEvent(input, runtimeEnv, true);
}

/**
 * Opportunistically retries one recoverable delivery whenever fresh tracking
 * traffic arrives. A Worker can stop after claiming a row but before recording
 * Meta's response, so an old `sending` row must be reclaimable too. Reusing the
 * original event ID makes that recovery safe even if Meta received attempt one.
 */
export async function retryOneFailedMetaEvent(runtimeEnv: MetaEnv = env as MetaEnv): Promise<void> {
	const config = runtimeConfig(runtimeEnv);
	if (!config.pixelId || !config.accessToken) return;
	// The leading `status IN ('failed','sending')` lets SQLite use the partial
	// index idx_meta_events_retry_recoverable. Without it, the OR/ORDER BY made
	// the planner SCAN every meta_events row on each call — and this runs after
	// every tracked page view, so a few thousand sent rows turned into tens of
	// millions of D1 rows read per day. The index scans only recoverable rows.
	const row = await runtimeEnv.DB
		.prepare(
			`SELECT event_id FROM meta_events
			 WHERE status IN ('failed','sending')
			   AND (status='failed' OR updated_at < datetime('now','-5 minutes'))
			 ORDER BY updated_at ASC
			 LIMIT 1`
		)
		.first<{ event_id: string }>();
	if (row) await claimAndDeliver(runtimeEnv.DB, row.event_id, runtimeEnv);
}
