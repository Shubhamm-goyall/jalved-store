import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { pickNominatimLocation } from '../src/lib/pincode.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('postal location prefers an exact Indian postcode and useful locality', () => {
	assert.deepEqual(pickNominatimLocation([
		{ address: { postcode: '999999', city: 'Wrong City', state: 'Wrong State', country_code: 'in' } },
		{ address: { postcode: '110001', town: 'New Delhi', 'ISO3166-2-lvl4': 'IN-DL', country_code: 'in' } },
	], '110001'), { city: 'New Delhi', state: 'Delhi' });
	assert.equal(pickNominatimLocation([{ address: { postcode: '110001', city: 'Delhi', state: 'Delhi', country_code: 'us' } }], '110001'), null);
	assert.equal(pickNominatimLocation([], '110001'), null);
});

test('postal location cleans district and tahsil suffixes before returning a city', () => {
	assert.deepEqual(pickNominatimLocation([{
		address: {
			postcode: '400001', state_district: 'Mumbai City District', state: 'Maharashtra', country_code: 'in',
		},
	}], '400001'), { city: 'Mumbai', state: 'Maharashtra' });
	assert.deepEqual(pickNominatimLocation([{
		address: {
			postcode: '151505', county: 'Mansa Tehsil', state_district: 'Mansa', 'ISO3166-2-lvl4': 'IN-PB', country_code: 'in',
		},
	}], '151505'), { city: 'Mansa', state: 'Punjab' });
	assert.deepEqual(pickNominatimLocation([{
		address: {
			postcode: '147004', county: 'Patiala Tahsil', state: 'Punjab', country_code: 'in',
		},
	}], '147004'), { city: 'Patiala', state: 'Punjab' });
});

test('pincode uses exact Nominatim search with independent cache, attribution and D1-free global throttling', () => {
	const endpoint = read('../src/pages/api/pincode.ts');
	const throttle = read('../src/lib/pincode-throttle.ts');
	const worker = read('../src/worker.ts');
	const config = read('../wrangler.jsonc');
	const checkout = read('../src/components/CheckoutModal.astro');
	const layout = read('../src/layouts/Base.astro');
	const migration = read('../migrations/0016_checkout_integrity_and_cost_guards.sql');
	assert.match(endpoint, /nominatim\.openstreetmap\.org\/search/);
	assert.match(endpoint, /searchParams\.set\('postalcode', pin\)/);
	assert.match(endpoint, /searchParams\.set\('countrycodes', 'in'\)/);
	assert.match(endpoint, /searchParams\.set\('addressdetails', '1'\)/);
	assert.match(endpoint, /'Accept-Language': 'en-IN,en;q=0\.9'/);
	assert.match(endpoint, /90 \* 86400_000/);
	assert.match(endpoint, /ON CONFLICT\(pin\) DO UPDATE/);
	assert.match(endpoint, /PINCODE_THROTTLE\.idFromName\('nominatim-global'\)/);
	assert.match(endpoint, /ORDER_OUTAGE_LEDGER\?\.get/);
	assert.match(endpoint, /pincode:v1:/);
	assert.match(throttle, /transaction/);
	assert.match(throttle, /reserved \+ 1100/);
	assert.match(worker, /export \{ PincodeThrottle \}/);
	assert.match(config, /"class_name": "PincodeThrottle"/);
	assert.match(endpoint, /'Retry-After': '1'/);
	assert.match(endpoint, /X-Pincode-Cache/);
	assert.match(migration, /external_api_throttle/);
	assert.match(migration, /idx_sessions_created_at/);
	assert.match(migration, /DELETE FROM pincodes/);
	assert.doesNotMatch(checkout, /jv-pin-status|OpenStreetMap contributors/);
	assert.match(layout, /openstreetmap\.org\/copyright/);
});

test('pincode autofills the state only and leaves city manual', () => {
	const checkout = read('../src/components/CheckoutModal.astro');
	assert.match(checkout, /name="pincode"[\s\S]*autocomplete="off"/);
	assert.match(checkout, /fetch\('\/api\/pincode\?pin=' \+ encodeURIComponent\(pin\)/);
	assert.match(checkout, /form\.state\.value = data\.state/);
	// City must never be written from the lookup — the upstream name is often
	// the revenue district rather than the customer's own city.
	assert.doesNotMatch(checkout, /form\.city\.value = data\./);
	// A slow response for an old PIN must not overwrite a newer one.
	assert.match(checkout, /token !== pinLookupToken/);
	// Saved addresses still never restore a PIN; it is retyped every time.
	assert.doesNotMatch(checkout, /addr\.pincode/);
});

test('Andaman & Nicobar destinations are refused by the server and mirrored in checkout', async () => {
	const { isBlockedDestination, BLOCKED_DESTINATION_MESSAGE } = await import('../src/lib/serviceability.ts');
	// Whole 744xxx block is Andaman & Nicobar.
	assert.equal(isBlockedDestination('744101', 'Andaman and Nicobar Islands'), true);
	assert.equal(isBlockedDestination('744304', ''), true);
	// State alone is enough when the PIN is mistyped.
	assert.equal(isBlockedDestination('110001', 'Andaman & Nicobar'), true);
	assert.equal(isBlockedDestination('110001', 'NICOBAR'), true);
	// Neighbouring West Bengal PINs in the same 74x band must stay serviceable.
	assert.equal(isBlockedDestination('743101', 'West Bengal'), false);
	assert.equal(isBlockedDestination('700001', 'West Bengal'), false);
	assert.equal(isBlockedDestination('147004', 'Punjab'), false);

	// The order endpoint is the enforcement point, not the form.
	const orders = read('../src/lib/orders.ts');
	assert.match(orders, /isBlockedDestination\(p\.pincode, p\.state\)/);
	assert.match(orders, /return \{ error: BLOCKED_DESTINATION_MESSAGE \}/);

	// Checkout mirrors the same constants rather than restating the rule.
	const checkout = read('../src/components/CheckoutModal.astro');
	assert.match(checkout, /blockedPinPrefixes: \[\.\.\.BLOCKED_PIN_PREFIXES\]/);
	assert.match(checkout, /blockedStateSource: BLOCKED_STATE_PATTERN\.source/);
	assert.doesNotMatch(checkout, /744/);
	assert.ok(BLOCKED_DESTINATION_MESSAGE.length > 20);
});

test('online checkout shows the charged price only and remains scrollable with a mobile keyboard', () => {
	const checkout = read('../src/components/CheckoutModal.astro');
	const layout = read('../src/layouts/Base.astro');
	assert.match(checkout, /state\.mode === 'online'/);
	assert.match(checkout, /return '₹' \+ Number\(n\)/);
	assert.match(checkout, /priceEl\.textContent = fmt\(total\)/);
	assert.match(checkout, /subtotalRowEl\.classList\.toggle\('hidden', onlineOnly\)/);
	assert.match(checkout, /var onlineAmount = chargedTotalFor\('online'\)/);
	assert.match(checkout, /id="jv-checkout-backdrop" class="fixed inset-0 z-50 bg-black\/50"/);
	assert.match(checkout, /id="jv-checkout-sheet"[^>]*class="fixed inset-x-3 bottom-\[2px\] z-\[51\]/);
	assert.doesNotMatch(checkout, /showModal\(\)/);
	assert.match(checkout, /max-h-\[calc\(100dvh-0\.75rem\)\]/);
	// The body IS pinned while the sheet is open: plain overflow:hidden stops
	// holding on iOS Safari once the keyboard opens, and the page behind bleeds
	// through the backdrop while typing. Inner-sheet scrolling stays intact
	// because the scroll area owns its gestures (touch-action:pan-y +
	// overscroll-contain) and keepFocusedFieldVisible manages keyboard
	// visibility inside the sheet.
	assert.match(checkout, /body\.style\.position = 'fixed'/);
	assert.doesNotMatch(checkout, /visualViewport\.offsetTop/);
	assert.match(checkout, /keepFocusedFieldVisible/);
	assert.match(checkout, /}, 420\)/);
	assert.match(checkout, /touch-action:pan-y/);
	assert.match(layout, /interactive-widget=resizes-content/);
});

test('checkout price preview is prominent, mode-aware, and preserves the charged total', () => {
	const checkout = read('../src/components/CheckoutModal.astro');
	assert.match(checkout, /linear-gradient\(135deg,#fbfff7_0%,#f3f8ed_100%\)/);
	assert.match(checkout, /id="jv-checkout-save-badge"/);
	assert.match(checkout, /Prepaid price/);
	assert.match(checkout, />FREE</);
	assert.match(checkout, /priceEl\.textContent = fmt\(total\)/);
	assert.match(checkout, /saveBadgeEl\.classList\.toggle\('hidden', !saved\)/);
});

test('floating iPhone checkout isolates backdrop, sheet, controls and autofill layers', () => {
	const checkout = read('../src/components/CheckoutModal.astro');
	assert.doesNotMatch(checkout, /jv-iphone-checkout/);
	assert.match(checkout, /#jv-checkout-backdrop[\s\S]*transform: translateZ\(0\)/);
	assert.match(checkout, /#jv-checkout-sheet[\s\S]*contain: layout paint style/);
	assert.match(checkout, /#jv-checkout-sheet input,[\s\S]*background-color: #fff/);
	assert.match(checkout, /input:-webkit-autofill[\s\S]*1000px #fff inset/);
});

test('checkout placeholders stay visibly lighter than entered customer details on iPhone', () => {
	const checkout = read('../src/components/CheckoutModal.astro');
	assert.match(checkout, /input::placeholder,[\s\S]*textarea::placeholder/);
	assert.match(checkout, /color: #9ca3af;[\s\S]*-webkit-text-fill-color: #9ca3af/);
	assert.match(checkout, /#jv-checkout-sheet input,[\s\S]*color: #111;[\s\S]*-webkit-text-fill-color: #111/);
});

test('product page removes the footer void and enlarges the logo inside the existing header height', () => {
	const checkout = read('../src/pages/products/[slug].astro');
	const layout = read('../src/layouts/Base.astro');
	const logoCache = read('../src/lib/logo-cache.ts');
	const logoEndpoint = read('../src/pages/api/logo.ts');
	const logoUpload = read('../src/pages/api/admin/logo.ts');
	assert.match(checkout, /<main class="mx-auto max-w-lg pb-8">/);
	assert.match(checkout, /pageFooter = document\.querySelector\('footer'\)/);
	assert.match(checkout, /footerClear/);
	assert.match(layout, /accent \? 'mt-0' : 'mt-10'/);
	assert.match(layout, /h-\[3\.25rem\] w-24 items-center justify-center overflow-hidden/);
	assert.match(layout, /px-4 py-1\.5/);
	assert.match(layout, /h-\[2\.875rem\] w-auto max-w-full flex-none bg-white/);
	assert.match(layout, /api\/logo\?v=\$\{LOGO_CACHE_VERSION\}/);
	assert.match(logoCache, /LOGO_CACHE_VERSION = '20260730-img2791'/);
	assert.match(logoEndpoint, /max-age=3600, stale-while-revalidate=86400/);
	assert.match(logoUpload, /caches\.default\.delete\(logoCacheKey\(request\.url\)\)/);
});

test('product price and sticky best-variant offer follow the supplied references', () => {
	const page = read('../src/pages/products/[slug].astro');
	assert.match(page, /text-2xl font-black/);
	assert.match(page, /formatRs/);
	assert.match(page, /return '₹' \+ Number\(n\)/);
	assert.doesNotMatch(page, /Save INR 100/);
	assert.match(page, /jv-sticky-variant-offer/);
	assert.match(page, /Tap to select/);
	assert.match(page, /absolute inset-x-3 bottom-full mb-2 flex justify-center bg-transparent/);
	assert.match(page, /max-w-full items-center.*rounded-full.*px-2\.5 py-1\.5/);
	assert.match(page, /mx-auto flex max-w-lg gap-2/);
	assert.match(page, /id="jv-cta-sticky-cod"[\s\S]*min-w-0 flex-1/);
	assert.match(page, /id="jv-cta-sticky-online"[\s\S]*min-w-0 flex-1/);
	assert.match(page, /stickyTrigger = variantSelector \|\| heroCta/);
	assert.match(page, /M5 9\.5 12 6l7 3\.5/);
});

test('Cashfree checkout is disabled while legacy payment recovery remains intact', () => {
	const availability = read('../src/lib/payment-availability.ts');
	const page = read('../src/pages/products/[slug].astro');
	const checkout = read('../src/components/CheckoutModal.astro');
	const cashfreeInitiate = read('../src/pages/api/cashfree/initiate.ts');
	const payuInitiate = read('../src/pages/api/payu/initiate.ts');
	const payuCallback = read('../src/pages/api/payu/callback.ts');
	const shipping = read('../src/pages/policies/shipping.astro');

	assert.match(availability, /ONLINE_PAYMENTS_ENABLED = false/);
	assert.match(page, /ONLINE_PAYMENTS_ENABLED && \([\s\S]*id="jv-cta-online"/);
	assert.match(page, /ONLINE_PAYMENTS_ENABLED && \([\s\S]*id="jv-cta-sticky-online"/);
	assert.match(page, /id="jv-cta-sticky-cod"[\s\S]*min-w-0 flex-1/);
	assert.match(page, /id=\{ONLINE_PAYMENTS_ENABLED \? 'jv-cta-ready-online' : 'jv-cta-ready-cod'\}/);
	assert.match(checkout, /ONLINE_PAYMENTS_ENABLED && \([\s\S]*id="jv-checkout-pay-online"/);
	assert.match(checkout, /state\.mode = ONLINE_PAYMENTS_AVAILABLE[\s\S]*\? 'online' : 'cod'/);
	assert.match(checkout, /fetch\('\/api\/cashfree\/initiate'/);
	assert.match(checkout, /sdk\.cashfree\.com\/js\/v3\/cashfree\.js/);
	assert.doesNotMatch(checkout, /\/api\/payu\/initiate/);
	assert.match(cashfreeInitiate, /if \(!ONLINE_PAYMENTS_ENABLED\) return json\([^;]+, 503\);/);
	assert.match(cashfreeInitiate, /createCashfreePaymentOrder/);
	assert.match(payuInitiate, /status: 410/);
	assert.match(payuInitiate, /PayU checkout has been retired/);
	assert.match(payuCallback, /export const POST/);
	assert.match(payuCallback, /export const GET/);
	assert.match(shipping, /ONLINE_PAYMENTS_ENABLED/);
});

test('WhatsApp recovery link auto-opens a prepaid-only ₹100-off checkout without changing normal pages', () => {
	const page = read('../src/pages/products/[slug].astro');
	const layout = read('../src/layouts/Base.astro');
	assert.match(page, /searchParams\.get\('recovery'\) === 'wa100'/);
	assert.match(page, /₹100 WhatsApp Saving Applied/);
	assert.match(page, /!whatsappRecoveryOffer && <button[\s\S]*id="jv-cta-cod"/);
	assert.match(page, /!whatsappRecoveryOffer && <button[\s\S]*id="jv-cta-sticky-cod"/);
	assert.match(page, /window\.addEventListener\('load'/);
	assert.match(page, /window\.jvCheckout\(\{ slug: slug, variantId: recoveryVariantId, qty: 1, mode: 'online' \}\)/);
	assert.match(page, /prepaidOnly=\{whatsappRecoveryOffer\}/);
	assert.match(layout, /prepaidOnly \? \['💳 Secure Prepaid Checkout'\]/);
	assert.match(page, /whatsappRecoveryOffer \? 100 : configuredPrepaidDiscountFor\(variant\)/);
	assert.match(page, /\.\.\.\(whatsappRecoveryOffer \? \{ prepaidDiscount: 100 \} : \{\}\)/);
});

test('product checkout embeds only the current product while search keeps the full catalogue', () => {
	const page = read('../src/pages/products/[slug].astro');
	const layout = read('../src/layouts/Base.astro');
	assert.match(page, /catalogProducts=\{allProducts\}/);
	assert.match(page, /checkoutProducts=\{\[checkoutProduct\]\}/);
	assert.match(page, /const checkoutProduct = whatsappRecoveryOffer/);
	assert.match(layout, /const searchIndex = catalogProducts\.map/);
	assert.match(layout, /<CheckoutModal products=\{checkoutProducts\}/);
});

test('storefront HTML cache retains a resilient stale fallback and bounds refresh time', () => {
	const middleware = read('../src/middleware.ts');
	const cacheKey = read('../src/lib/storefront-cache.ts');
	const adminProducts = read('../src/pages/api/admin/products.ts');
	const wrangler = read('../wrangler.jsonc');
	assert.match(wrangler, /"version_metadata"\s*:\s*\{\s*"binding"\s*:\s*"CF_VERSION_METADATA"/);
	assert.match(middleware, /CF_VERSION_METADATA\?\.id/);
	assert.match(cacheKey, /__jv_html_cache/);
	assert.match(middleware, /storefrontHtmlCacheKey\(url\.origin, p\)/);
	assert.match(adminProducts, /caches\.default\.delete\(storefrontHtmlCacheKey\(origin, path\)\)/);
	assert.match(middleware, /CACHE_RETENTION_SECONDS = 7 \* 24 \* 60 \* 60/);
	assert.match(middleware, /REFRESH_WAIT_MS = 1500/);
	assert.match(middleware, /backgroundRefreshes/);
	assert.match(middleware, /if \(fallbackSameRelease\)/);
	assert.match(middleware, /Promise\.race\(\[render, timeout\]\)/);
	assert.match(middleware, /response\.arrayBuffer\(\)/);
	assert.match(middleware, /Content-Length/);
	assert.match(middleware, /stale-if-error=86400/);
	assert.match(middleware, /X-JV-Edge-Cache/);
	assert.match(middleware, /result\.response\.status >= 500/);
});
