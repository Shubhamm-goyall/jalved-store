export const LOGO_CACHE_VERSION = '20260730-img2791';

export function logoCacheKey(requestUrl: string): Request {
	const url = new URL('/api/logo', requestUrl);
	url.searchParams.set('asset', LOGO_CACHE_VERSION);
	return new Request(url.toString(), { method: 'GET' });
}
