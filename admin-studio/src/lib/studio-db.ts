import { env } from 'cloudflare:workers';

// Writable adapter for Admin Studio's OWN database (binding STUDIO_DB).
// This module must never touch the production store database binding —
// the read-only contract test enforces that. All SQL that mutates state
// lives in this file only, against studio-owned tables.

type StudioD1 = {
	prepare(query: string): {
		bind(...values: unknown[]): { run(): Promise<unknown>; all<T>(): Promise<{ results?: T[] }> };
		all<T>(): Promise<{ results?: T[] }>;
	};
};

function studio(): StudioD1 {
	const binding = (env as unknown as { STUDIO_DB?: StudioD1 }).STUDIO_DB;
	if (!binding) throw new Error('STUDIO_DB binding is not configured.');
	return binding;
}

export type AuditEntry = { id: number; at: string; actor_role: string; action: string; target: string | null; detail: string | null; ok: number };
export type OrderNote = { id: number; order_number: string; note: string; actor_role: string; created_at: string };
export type RecoveryUpdate = { lead_key: string; method: string; status: string; note: string | null; actor_role: string; updated_at: string };

export async function logAction(actorRole: string, action: string, target: string | null, detail: string | null, ok: boolean): Promise<void> {
	await studio()
		.prepare(`INSERT INTO audit_log (actor_role, action, target, detail, ok) VALUES (?, ?, ?, ?, ?)`)
		.bind(actorRole, action, target, detail ? detail.slice(0, 500) : null, ok ? 1 : 0)
		.run();
}

export async function addOrderNote(orderNumber: string, note: string, actorRole: string): Promise<void> {
	await studio()
		.prepare(`INSERT INTO order_notes (order_number, note, actor_role) VALUES (?, ?, ?)`)
		.bind(orderNumber, note.slice(0, 1000), actorRole)
		.run();
}

export async function getOrderNotes(orderNumber: string): Promise<OrderNote[]> {
	const result = await studio()
		.prepare(`SELECT id, order_number, note, actor_role, created_at FROM order_notes WHERE order_number = ? ORDER BY created_at DESC, id DESC LIMIT 100`)
		.bind(orderNumber)
		.all<OrderNote>();
	return result.results || [];
}

export async function recentAuditLog(limit = 50): Promise<AuditEntry[]> {
	const result = await studio()
		.prepare(`SELECT id, at, actor_role, action, target, detail, ok FROM audit_log ORDER BY at DESC, id DESC LIMIT ?`)
		.bind(Math.min(200, Math.max(1, limit)))
		.all<AuditEntry>();
	return result.results || [];
}

export async function getRecoveryUpdates(): Promise<RecoveryUpdate[]> {
	const result = await studio().prepare(`SELECT lead_key,method,status,note,actor_role,updated_at FROM recovery_updates ORDER BY updated_at DESC LIMIT 1000`).all<RecoveryUpdate>();
	return result.results || [];
}

export async function saveRecoveryUpdate(leadKey: string, method: string, status: string, note: string, actorRole: string): Promise<void> {
	await studio().prepare(`INSERT INTO recovery_updates (lead_key,method,status,note,actor_role,updated_at) VALUES (?,?,?,?,?,datetime('now'))
		ON CONFLICT(lead_key) DO UPDATE SET method=excluded.method,status=excluded.status,note=excluded.note,actor_role=excluded.actor_role,updated_at=datetime('now')`)
		.bind(leadKey, method, status, note.slice(0, 1000) || null, actorRole).run();
}

export type ProductTimezone = { slug: string; offset_minutes: number; label: string; updated_at: string };

/** Reporting timezone per product slug. Absent rows fall back to IST. */
export async function getProductTimezones(): Promise<Map<string, ProductTimezone>> {
	const result = await studio()
		.prepare(`SELECT slug, offset_minutes, label, updated_at FROM product_timezones`)
		.all<ProductTimezone>();
	return new Map((result.results || []).map((row) => [row.slug, row]));
}

export async function setProductTimezone(slug: string, offsetMinutes: number, label: string, actorRole: string): Promise<void> {
	await studio()
		.prepare(
			`INSERT INTO product_timezones (slug, offset_minutes, label, actor_role, updated_at)
			 VALUES (?, ?, ?, ?, datetime('now'))
			 ON CONFLICT(slug) DO UPDATE SET
			   offset_minutes=excluded.offset_minutes, label=excluded.label,
			   actor_role=excluded.actor_role, updated_at=excluded.updated_at`,
		)
		.bind(slug.slice(0, 120), Math.trunc(offsetMinutes), label.slice(0, 80), actorRole)
		.run();
}
