/**
 * Emergency customer-facing payment switch. Keep Cashfree callbacks and
 * reconciliation routes intact for previously attempted payments, but do not
 * expose or create any new prepaid checkout while the gateway is blocked.
 */
export const ONLINE_PAYMENTS_ENABLED = false;
