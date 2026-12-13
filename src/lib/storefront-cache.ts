export const STOREFRONT_HTML_CACHE_PARAM = '__jv_html_cache';

/**
 * Recovery checkout pages intentionally change the rendered purchase flow.
 * They must never share the canonical product-page cache used by normal and
 * campaign traffic, otherwise one version could be served to the other.
 */
export function bypassStorefrontHtmlCache(url: URL): boolean {
	return url.searchParams.get('recovery') === 'wa100';
}

/**
 * Keep storefront cache reads and admin invalidation on the exact same key.
 * Campaign query parameters are intentionally excluded so every visitor shares
 * one known-good HTML copy for a canonical storefront path.
 */
export function storefrontHtmlCacheKey(origin: string, pathname: string): Request {
	const url = new URL(pathname, origin);
	url.search = '';
	url.hash = '';
	url.searchParams.set(STOREFRONT_HTML_CACHE_PARAM, '1');
	return new Request(url.toString(), { method: 'GET' });
}
