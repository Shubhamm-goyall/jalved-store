export type CodDuplicateReason = 'phone' | 'browser' | 'ip';
export type CodDuplicateColumn = 'phone' | 'browser_id' | 'ip';

export const COD_DUPLICATE_WINDOWS = {
	phone: '-30 days',
	browser: '-30 days',
	ip: '-30 days',
} as const;

/** Product-independent lookup used for the fast, customer-friendly early exit. */
export function codDuplicateLookupSql(column: CodDuplicateColumn): string {
	return `SELECT order_number,meta_tracking_token FROM orders
		 WHERE payment_method='cod' AND ${column}=?
		 AND created_at>=datetime('now',?) ORDER BY id DESC LIMIT 1`;
}

/**
 * Final atomic guard appended to the COD INSERT ... SELECT statement. Keeping
 * the check inside the insert closes the gap where two simultaneous requests
 * could both pass a separate SELECT before either order existed.
 */
export const COD_ATOMIC_INSERT_GUARD_SQL = `WHERE NOT EXISTS (
	SELECT 1 FROM orders AS existing_phone
	WHERE existing_phone.payment_method='cod'
	  AND existing_phone.phone=?
	  AND existing_phone.created_at>=datetime('now','-30 days')
)
AND (?='' OR NOT EXISTS (
	SELECT 1 FROM orders AS existing_browser
	WHERE existing_browser.payment_method='cod'
	  AND existing_browser.browser_id=?
	  AND existing_browser.browser_id IS NOT NULL
	  AND existing_browser.created_at>=datetime('now','-30 days')
))
AND (?='' OR NOT EXISTS (
	SELECT 1 FROM orders AS existing_ip
	WHERE existing_ip.payment_method='cod'
	  AND existing_ip.ip=?
	  AND existing_ip.ip IS NOT NULL
	  AND existing_ip.created_at>=datetime('now','-30 days')
))`;

export function codAtomicGuardBindings(phone: string, browserId: string | null, ip: string | null): string[] {
	const browser = browserId || '';
	const clientIp = ip || '';
	return [phone, browser, browser, clientIp, clientIp];
}
