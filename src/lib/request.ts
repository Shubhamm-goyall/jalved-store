/** Return one normalized client IP without trusting a comma-separated proxy chain. */
export function normalizeClientIp(value: string | null | undefined): string | null {
	const first = (value || '').split(',')[0]?.trim() || '';
	if (!first || first.length > 64 || !/^[0-9a-f:.]+$/i.test(first)) return null;
	return first;
}

export function clientIpFromRequest(request: Request): string | null {
	return normalizeClientIp(request.headers.get('cf-connecting-ip')) || normalizeClientIp(request.headers.get('x-forwarded-for'));
}
