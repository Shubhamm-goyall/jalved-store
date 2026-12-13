import { DurableObject } from 'cloudflare:workers';

/** One global, D1-independent scheduler for Nominatim's one-request-per-second policy. */
export class PincodeThrottle extends DurableObject<Env> {
	async fetch(): Promise<Response> {
		const now = Date.now();
		const slot = await this.ctx.storage.transaction(async (transaction) => {
			const previous = (await transaction.get<number>('next_allowed_ms')) || 0;
			const reserved = Math.max(now, previous);
			await transaction.put('next_allowed_ms', reserved + 1100);
			return reserved;
		});
		const waitMs = Math.max(0, slot - now);
		if (waitMs > 4500) return Response.json({ ok: false, waitMs }, { status: 429 });
		return Response.json({ ok: true, waitMs });
	}
}
