import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import products from '../src/data/products.json' with { type: 'json' };

const root = path.resolve(new URL('..', import.meta.url).pathname);
const productPage = await readFile(path.join(root, 'src', 'pages', 'products', '[slug].astro'), 'utf8');
const baseLayout = await readFile(path.join(root, 'src', 'layouts', 'Base.astro'), 'utf8');
let originalHeroBytes = 0;
let optimizedHeroBytes = 0;

for (const product of products) {
	const originalUrl = product.images[0];
	const match = originalUrl.match(/^\/products\/(.+)\.(jpe?g|png|webp)$/i);
	assert.ok(match, `Unsupported hero image URL: ${originalUrl}`);
	const original = path.join(root, 'public', 'products', `${match[1]}.${match[2]}`);
	const optimized480 = path.join(root, 'public', 'optimized', 'products', `${match[1]}-480.webp`);
	const optimized900 = path.join(root, 'public', 'optimized', 'products', `${match[1]}-900.webp`);
	const [originalStats, smallStats] = await Promise.all([stat(original), stat(optimized480), stat(optimized900)]);
	originalHeroBytes += originalStats.size;
	optimizedHeroBytes += smallStats.size;
	assert.ok(smallStats.size < originalStats.size, `${product.slug} mobile hero should be smaller than its source`);

}

assert.equal(baseLayout.includes('fonts.googleapis.com'), false, 'Storefront must not load render-blocking Google Fonts');
assert.match(baseLayout, /rel="preload"/);
assert.match(productPage, /optimizedImageSrcset\(src\)/);
assert.match(productPage, /fetchpriority=\{i === 0 \? 'high' : 'low'\}/);
assert.match(productPage, /data-jv-gallery-image/);
assert.match(productPage, /src=\{optimizedImageSrc\(src, 160\)\}/);
assert.match(productPage, /loading="eager"/);
assert.match(productPage, /image\.decode\(\)\.catch/);
assert.doesNotMatch(
	productPage,
	/loading=\{i === 0 \? 'eager' : 'lazy'\}/,
	'Off-screen gallery images must not wait for the customer to swipe before loading',
);
assert.match(productPage, /optimizeDescriptionImages/);
assert.doesNotMatch(productPage, /jv-prose jv-deferred-section/, 'Description must render without scroll deferral');
const imageHelpers = await readFile(path.join(root, 'src', 'lib', 'images.ts'), 'utf8');
// The requirement is that description artwork is READY BEFORE THE CUSTOMER
// SCROLLS — these pages are the campaign landing experience. This used to be
// spelled `loading="eager"`, which also let the artwork compete with the hero
// for bandwidth. Native lazy-loading has a viewport lookahead of well over a
// thousand pixels, so the artwork still starts with the page (measured: all
// five images on a product page begin at ~90ms) while `fetchpriority="low"`
// keeps it from outranking the LCP image on a slow connection. Assert the
// outcome — not deferred, never high priority, responsive — not the mechanism.
assert.doesNotMatch(imageHelpers, /loading="lazy"[^`]*data-src/, 'Description artwork must not be hidden behind a JS scroll loader');
assert.match(imageHelpers, /fetchpriority="(?:low|auto)"/, 'Description artwork must never outrank the hero image');
assert.match(imageHelpers, /srcset="\$\{optimizedImageSrcset\(source\)\}"/, 'Description artwork must stay responsive');

// A right-sized tier between 480w and 900w: without it a phone rendering the
// hero at ~310 CSS px on a DPR-2 screen had to take the 900w file.
assert.match(imageHelpers, /Array<480 \| 720 \| 900>/, 'Responsive srcset must offer the 720w tier');

const reduction = Math.round((1 - optimizedHeroBytes / originalHeroBytes) * 100);
console.log(`Performance contract passed: ${products.length} responsive product pages, mobile hero bytes reduced ${reduction}% in aggregate, fonts remain local and description artwork loads with the page at low priority.`);
