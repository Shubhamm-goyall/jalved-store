export type ReadSnapshot<T> = {
	value: T;
	generatedAt: string;
	stale: boolean;
	source: 'live' | 'memory' | 'edge' | 'stale';
};

type CacheEntry<T> = { value: T; generatedAtMs: number };
type ReliableReadOptions = {
	freshMs?: number;
	staleMs?: number;
	persist?: boolean;
};

const DEFAULT_FRESH_MS = 20_000;
const DEFAULT_STALE_MS = 6 * 60 * 60 * 1000;
const MAX_MEMORY_ENTRIES = 96;
const CACHE_VERSION = 'v1';
const memory = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<ReadSnapshot<unknown>>>();

function cacheUrl(key: string): string {
	return `https://jalveda.store/adminstudio/.snapshot/${CACHE_VERSION}/${encodeURIComponent(key)}`;
}

function edgeCache(): Cache | undefined {
	try {
		return (globalThis as typeof globalThis & { caches?: CacheStorage & { default?: Cache } }).caches?.default;
	} catch {
		return undefined;
	}
}

function remember<T>(key: string, entry: CacheEntry<T>): void {
	memory.delete(key);
	memory.set(key, entry);
	while (memory.size > MAX_MEMORY_ENTRIES) memory.delete(memory.keys().next().value as string);
}

async function readEdge<T>(key: string): Promise<CacheEntry<T> | undefined> {
	const cache = edgeCache();
	if (!cache) return undefined;
	try {
		const response = await cache.match(cacheUrl(key));
		if (!response?.ok) return undefined;
		const parsed = await response.json() as Partial<CacheEntry<T>>;
		if (!Number.isFinite(parsed.generatedAtMs) || !('value' in parsed)) return undefined;
		return parsed as CacheEntry<T>;
	} catch {
		return undefined;
	}
}

async function writeEdge<T>(key: string, entry: CacheEntry<T>, staleMs: number): Promise<void> {
	const cache = edgeCache();
	if (!cache) return;
	try {
		await cache.put(cacheUrl(key), new Response(JSON.stringify(entry), {
			headers: {
				'Content-Type': 'application/json',
				'Cache-Control': `public, max-age=${Math.max(60, Math.ceil(staleMs / 1000))}`,
			},
		}));
	} catch {
		// Cache availability must never decide whether an authenticated page works.
	}
}

function result<T>(entry: CacheEntry<T>, stale: boolean, source: ReadSnapshot<T>['source']): ReadSnapshot<T> {
	return { value: entry.value, generatedAt: new Date(entry.generatedAtMs).toISOString(), stale, source };
}

/**
 * Coalesces identical reads, keeps a very short fresh snapshot, and falls back
 * to the last successful result when production D1 has a transient failure.
 *
 * `persist` is reserved for aggregate/non-PII data. Customer/order records use
 * isolate memory only and are never written to the Cache API.
 */
export async function reliableRead<T>(key: string, loader: () => Promise<T>, options: ReliableReadOptions = {}): Promise<ReadSnapshot<T>> {
	const freshMs = Math.max(0, options.freshMs ?? DEFAULT_FRESH_MS);
	const staleMs = Math.max(freshMs, options.staleMs ?? DEFAULT_STALE_MS);
	const now = Date.now();
	let fallback = memory.get(key) as CacheEntry<T> | undefined;
	if (fallback && now - fallback.generatedAtMs <= freshMs) return result(fallback, false, 'memory');

	if (options.persist && !fallback) {
		fallback = await readEdge<T>(key);
		if (fallback) {
			remember(key, fallback);
			if (now - fallback.generatedAtMs <= freshMs) return result(fallback, false, 'edge');
		}
	}

	const existing = inflight.get(key) as Promise<ReadSnapshot<T>> | undefined;
	if (existing) return existing;

	const pending = (async (): Promise<ReadSnapshot<T>> => {
		try {
			const value = await loader();
			const entry: CacheEntry<T> = { value, generatedAtMs: Date.now() };
			remember(key, entry);
			if (options.persist) await writeEdge(key, entry, staleMs);
			return result(entry, false, 'live');
		} catch (error) {
			if (fallback && Date.now() - fallback.generatedAtMs <= staleMs) {
				console.warn(JSON.stringify({ event: 'studio_stale_snapshot', key, ageMs: Date.now() - fallback.generatedAtMs }));
				return result(fallback, true, 'stale');
			}
			throw error;
		} finally {
			inflight.delete(key);
		}
	})();
	inflight.set(key, pending as Promise<ReadSnapshot<unknown>>);
	return pending;
}

