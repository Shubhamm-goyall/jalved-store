import assert from 'node:assert/strict';
import test from 'node:test';
import { bypassStorefrontHtmlCache, storefrontHtmlCacheKey } from '../src/lib/storefront-cache.ts';

test('storefront HTML cache keys ignore campaign parameters and stay canonical', () => {
	const product = storefrontHtmlCacheKey(
		'https://jalveda.store',
		'/products/sugar-nabhi-oil/?fbclid=campaign&utm_source=meta',
	);
	assert.equal(product.method, 'GET');
	assert.equal(product.url, 'https://jalveda.store/products/sugar-nabhi-oil/?__jv_html_cache=1');

	const home = storefrontHtmlCacheKey('https://jalveda.store', '/?utm_campaign=sale');
	assert.equal(home.url, 'https://jalveda.store/?__jv_html_cache=1');
});

test('the WhatsApp prepaid recovery page never shares the normal storefront cache', () => {
	assert.equal(
		bypassStorefrontHtmlCache(new URL('https://jalveda.store/products/sugar-balance-nabhi-oil/?recovery=wa100')),
		true,
	);
	assert.equal(
		bypassStorefrontHtmlCache(new URL('https://jalveda.store/products/sugar-balance-nabhi-oil/?utm_source=whatsapp')),
		false,
	);
});
