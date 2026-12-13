const DEFAULT_DELAYS_MS = [80, 240, 600] as const;

export type D1RetryOptions = {
	delaysMs?: readonly number[];
	sleep?: (milliseconds: number) => Promise<void>;
};

/** Retry only Cloudflare/D1 availability failures, never validation or constraint errors. */
export function isTransientD1Error(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error || '');
	return /D1_ERROR:\s*(?:internal error|database is locked)|D1_ERROR:.*(?:(?:exceed|reached).*(?:daily|quota|limit)|(?:daily|quota|limit).*(?:exceed|reached)|too many requests)|network connection lost|temporarily unavailable|service unavailable|timed?\s*out/i.test(message);
}

export async function withD1Retry<T>(operation: () => Promise<T>, options: D1RetryOptions = {}): Promise<T> {
	const delays = options.delaysMs || DEFAULT_DELAYS_MS;
	const sleep = options.sleep || ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
	let lastError: unknown;
	for (let attempt = 0; attempt <= delays.length; attempt += 1) {
		try {
			return await operation();
		} catch (error) {
			lastError = error;
			if (!isTransientD1Error(error) || attempt === delays.length) throw error;
			await sleep(delays[attempt]);
		}
	}
	throw lastError;
}
