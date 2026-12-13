export type D1Executor = {
	prepare(query: string): {
		bind(...values: unknown[]): unknown;
		all<T>(): Promise<{ results?: T[]; success?: boolean; error?: string }>;
		first<T>(): Promise<T | null>;
	};
	batch<T = unknown>(statements: unknown[]): Promise<Array<{ results?: T[]; success?: boolean; error?: string }>>;
};
export type D1Like = D1Executor & {
	withSession?(constraint?: 'first-unconstrained' | 'first-primary' | string): D1Executor;
};

const MUTATION = /\b(?:INSERT|UPDATE|DELETE|UPSERT|REPLACE|CREATE|ALTER|DROP|TRUNCATE|VACUUM|ATTACH|DETACH|REINDEX|ANALYZE|PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i;
const COMMENT = /(?:--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)/g;
const READ_RETRY_DELAYS = [80, 240, 600] as const;
const READ_ATTEMPT_TIMEOUT_MS = 5_000;

class D1ReadTimeoutError extends Error {}

export function isTransientD1ReadError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error || '');
	return /D1_ERROR:\s*(?:internal error|database is locked)|network connection lost|temporarily unavailable|service unavailable|timed?\s*out/i.test(message);
}

async function withReadTimeout<T>(operation: () => Promise<T>, timeoutMs: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			operation(),
			new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new D1ReadTimeoutError(`Admin Studio source read timed out after ${timeoutMs}ms.`)), timeoutMs); }),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

export async function withD1ReadRetry<T>(operation: () => Promise<T>, sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)), timeoutMs = READ_ATTEMPT_TIMEOUT_MS): Promise<T> {
	for (let attempt = 0; attempt <= READ_RETRY_DELAYS.length; attempt += 1) {
		try {
			return await withReadTimeout(operation, timeoutMs);
		} catch (error) {
			// A timed-out D1 promise cannot be cancelled. Retrying it would leave the
			// first expensive query running and multiply source pressure, so the
			// reliable snapshot layer handles this failure instead.
			if (error instanceof D1ReadTimeoutError) throw error;
			if (!isTransientD1ReadError(error) || attempt === READ_RETRY_DELAYS.length) throw error;
			await sleep(READ_RETRY_DELAYS[attempt]);
		}
	}
	throw new Error('Unreachable D1 retry state.');
}

export function assertReadOnlySql(sql: string): string {
	const normalized = sql.replace(COMMENT, ' ').trim();
	if (!normalized) throw new Error('Read-only query cannot be empty.');
	if (normalized.includes(';')) throw new Error('Read-only queries must contain exactly one statement.');
	if (!/^(?:SELECT|WITH)\b/i.test(normalized)) throw new Error('Production data access allows SELECT/WITH queries only.');
	// SQLite's scalar replace(value, from, to) function is safe inside SELECTs.
	// Ignore only the function-call spelling while continuing to reject the
	// replacement write statements and every other write keyword.
	const mutationCheck = normalized.replace(/\bREPLACE\s*(?=\()/gi, '');
	if (MUTATION.test(mutationCheck)) throw new Error('Production mutation SQL is forbidden in Admin Studio.');
	return normalized;
}

export class ReadonlyDatabase {
	readonly #db: D1Executor;

	constructor(db: D1Executor) {
		this.#db = db;
	}

	async all<T>(sql: string, values: unknown[] = []): Promise<T[]> {
		return withD1ReadRetry(async () => {
			const statement = this.#db.prepare(assertReadOnlySql(sql));
			const bound = values.length ? statement.bind(...values) : statement;
			const result = await (bound as ReturnType<D1Executor['prepare']>).all<T>();
			if (result.success === false) throw new Error(result.error || 'Read-only D1 query failed.');
			return result.results || [];
		});
	}

	async first<T>(sql: string, values: unknown[] = []): Promise<T | null> {
		return withD1ReadRetry(async () => {
			const statement = this.#db.prepare(assertReadOnlySql(sql));
			const bound = values.length ? statement.bind(...values) : statement;
			return (bound as ReturnType<D1Executor['prepare']>).first<T>();
		});
	}

	async batch<T>(queries: Array<{ sql: string; values?: unknown[] }>): Promise<T[][]> {
		return withD1ReadRetry(async () => {
			const statements = queries.map(({ sql, values = [] }) => {
				const statement = this.#db.prepare(assertReadOnlySql(sql));
				return values.length ? statement.bind(...values) : statement;
			});
			const results = await this.#db.batch<T>(statements);
			return results.map((result) => {
				if (result.success === false) throw new Error(result.error || 'Read-only D1 batch query failed.');
				return result.results || [];
			});
		});
	}
}
