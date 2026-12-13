import astro from '@astrojs/cloudflare/entrypoints/server';
import { consumeOrderFailoverBatch, reconcileOutageLedger, type OrderFailoverMessage } from './lib/order-failover';
import { retryOneFailedMetaEvent } from './lib/meta';
export { PincodeThrottle } from './lib/pincode-throttle';

export default {
	fetch: astro.fetch,
	queue(batch: MessageBatch<OrderFailoverMessage>, runtimeEnv: Env): Promise<void> {
		return consumeOrderFailoverBatch(batch, runtimeEnv);
	},
	async scheduled(controller: ScheduledController, runtimeEnv: Env): Promise<void> {
		void controller;
		await reconcileOutageLedger(runtimeEnv);
		// Guarantees eventual CAPI retry even during quiet traffic. Opportunistic
		// browser-event probes are deliberately sampled to avoid tens of thousands
		// of empty D1 reads per day.
		try { await retryOneFailedMetaEvent(runtimeEnv); } catch (error) { console.error('[scheduled] Meta retry probe failed', error); }
	},
} satisfies ExportedHandler<Env, OrderFailoverMessage>;
