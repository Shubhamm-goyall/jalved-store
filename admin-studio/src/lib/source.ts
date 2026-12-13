import { env } from 'cloudflare:workers';
import { ReadonlyDatabase, type D1Like } from './readonly-db';

/** The only bridge from the production D1 binding into Admin Studio. */
export function sourceDb(): ReadonlyDatabase {
	const database = env.DB as unknown as D1Like;
	// Sessions are safe even before read replication is enabled. Once it is
	// enabled at the database level, aggregate Admin Studio reads can be served
	// by the nearest replica instead of competing with checkout writes on the
	// primary. Admin Studio never needs read-your-own-writes from the store DB.
	const source = database.withSession?.('first-unconstrained') ?? database;
	return new ReadonlyDatabase(source);
}
