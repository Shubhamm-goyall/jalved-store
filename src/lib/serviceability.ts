/**
 * Destinations the store will not accept orders for.
 *
 * The server is the enforcement point (validateOrderPayload); checkout mirrors
 * this rule only so the customer finds out while typing rather than after
 * tapping pay. Both sides read the constants below, so the rule cannot drift.
 *
 * PIN prefix is the reliable signal. The State field is free text — the pincode
 * lookup fills it, but a customer can clear or retype it — whereas the whole
 * 744xxx block is Andaman & Nicobar and nothing else. The state test is a
 * secondary net for someone who types the state but mistypes the PIN.
 */
export const BLOCKED_PIN_PREFIXES = ['744'] as const;
export const BLOCKED_STATE_PATTERN = /andaman|nicobar/i;
export const BLOCKED_DESTINATION_MESSAGE =
	'We are not delivering to the Andaman & Nicobar Islands right now. Please use a delivery address in another state.';

export function isBlockedDestination(pincode: unknown, state: unknown): boolean {
	const pin = String(pincode ?? '').replace(/\D/g, '');
	if (BLOCKED_PIN_PREFIXES.some((prefix) => pin.startsWith(prefix))) return true;
	return BLOCKED_STATE_PATTERN.test(String(state ?? ''));
}
