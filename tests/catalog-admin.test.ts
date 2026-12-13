import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { catalogDescriptionHtml, catalogSlug, parseCatalogVariants, parseEditedCatalogVariants, sanitizeCatalogHtml } from '../src/lib/catalog-admin.ts';
import { normalizeCatalogPageConfig } from '../src/lib/catalog-page.ts';
import { computeDiscountPct, formatPrice } from '../src/lib/format.ts';
import { optimizeDescriptionImages } from '../src/lib/images.ts';

function formForVariants(rows: Array<{ title: string; price: string; mrp?: string; sku?: string; grams?: string; available?: string }>): FormData {
	const form = new FormData();
	for (const row of rows) {
		form.append('variant_title', row.title);
		form.append('variant_price', row.price);
		form.append('variant_mrp', row.mrp || '');
		form.append('variant_sku', row.sku || '');
		form.append('variant_grams', row.grams || '0');
		form.append('variant_available', row.available ?? '1');
	}
	return form;
}

test('catalog slugs are stable, safe and bounded', () => {
	assert.equal(catalogSlug('  Ayurvedic Copper Bottle™  '), 'ayurvedic-copper-bottle');
	assert.match(catalogSlug('A'.repeat(200)), /^a{100}$/);
});

test('plain descriptions become safe paragraphs without executable markup', () => {
	const html = catalogDescriptionHtml('Benefits & care\nUse daily\n\n<script>alert(1)</script>');
	assert.equal(html, '<p>Benefits &amp; care<br>Use daily</p>\n<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
	assert.doesNotMatch(html, /<script>/);
});

test('full-page editor descriptions preserve useful content and strip executable markup', () => {
	const html = sanitizeCatalogHtml('<h2 onclick="steal()">Benefits</h2><script>alert(1)</script><img src="javascript:bad" width="1080" height="720" onerror="steal()"><a href="https://jalveda.store/policies/refund" style="color:red">Policy</a><iframe src="https://bad.test"></iframe>');
	assert.equal(html, '<h2>Benefits</h2><img width="1080" height="720" loading="lazy" decoding="async"><a href="https://jalveda.store/policies/refund" rel="noopener noreferrer">Policy</a>');
	assert.doesNotMatch(html, /script|iframe|onclick|onerror|javascript:|style=/i);
});

test('full-page editor bounds conversion sections and keeps stable variant identities', () => {
	const config = normalizeCatalogPageConfig({
		promoBadge: 'Launch offer', showReviews: false,
		deliverySteps: [{ label: 'Placed', offsetDays: -8 }, { label: 'Packed', offsetDays: 2 }, { label: 'Arrives', offsetDays: 99 }],
		trustBadges: [
			{ kind: 'return', label: 'Easy', detail: 'Returns' }, { kind: 'shield', label: 'Safe', detail: 'Checkout' },
			{ kind: 'truck', label: 'Free', detail: 'Shipping' }, { kind: 'support', label: 'Real', detail: 'Support' },
			{ kind: 'quality', label: 'Quality', detail: 'Checked' },
		],
		faqs: [{ question: 'Question?', answer: 'Answer.' }], reviews: [{ name: 'A', text: 'Good', rating: 8 }],
	}, 'Edited product');
	assert.equal(config.promoBadge, 'Launch offer');
	assert.equal(config.showReviews, false);
	assert.deepEqual(config.deliverySteps.map((step) => step.offsetDays), [0, 2, 30]);
	assert.equal(config.reviews[0].rating, 5);
	const variants = parseEditedCatalogVariants([{ id: 987654321, title: 'Pack of 1', price: 699, mrp: 1398, prepaidDiscount: 100, available: true, grams: 100, sku: 'JV-1' }]);
	assert.equal(variants[0].id, 987654321);
	assert.equal(variants[0].prepaidDiscount, 100);
});

test('variants preserve canonical prices, discount inputs, stock flags, SKU and weight', () => {
	const parsed = parseCatalogVariants(formForVariants([
		{ title: 'Pack of 1', price: '699', mrp: '1398', sku: 'JV-ONE', grams: '350', available: '1' },
		{ title: 'Pack of 2', price: '999', mrp: '1998', sku: 'JV-TWO', grams: '700', available: '0' },
	]), 9000);
	assert.deepEqual(parsed, [
		{ id: 9000, title: 'Pack of 1', price: 699, mrp: 1398, available: true, grams: 350, sku: 'JV-ONE' },
		{ id: 9001, title: 'Pack of 2', price: 999, mrp: 1998, available: false, grams: 700, sku: 'JV-TWO' },
	]);
});

test('invalid or misleading variant pricing is rejected', () => {
	assert.throws(() => parseCatalogVariants(formForVariants([{ title: 'Pack', price: '0', mrp: '100' }])), /greater than zero/);
	assert.throws(() => parseCatalogVariants(formForVariants([{ title: 'Pack', price: '699', mrp: '500' }])), /cannot be below/);
});

test('customer prices use only the rupee symbol with Indian grouping', () => {
	assert.equal(formatPrice(689), '₹689');
	assert.equal(formatPrice(123456), '₹1,23,456');
	assert.equal(formatPrice(699.5), '₹699.50');
	assert.doesNotMatch(formatPrice(689), /Rs\.|INR/);
	assert.equal(computeDiscountPct(699, 1398), 50);
	assert.equal(computeDiscountPct(699, null), null);
});

test('Sugar Balance Nabhi Patch Kit preserves reference packs, media and prepaid prices', () => {
	const products = JSON.parse(readFileSync(new URL('../src/data/products.json', import.meta.url), 'utf8'));
	const orders = readFileSync(new URL('../src/lib/orders.ts', import.meta.url), 'utf8');
	const checkout = readFileSync(new URL('../src/components/CheckoutModal.astro', import.meta.url), 'utf8');
	const productPage = readFileSync(new URL('../src/pages/products/[slug].astro', import.meta.url), 'utf8');
	const product = products.find((entry: { slug?: string }) => entry.slug === 'sugar-balance-nabhi-patch-kit');
	assert.ok(product);
	assert.equal(product.images.length, 7);
	assert.equal((product.descriptionHtml.match(/<img /g) || []).length, 6);
	assert.deepEqual(
		product.variants.map((variant: { title: string; price: number; mrp: number; prepaidDiscount: number }) => ({
			title: variant.title,
			price: variant.price,
			mrp: variant.mrp,
			prepaidPrice: variant.price - variant.prepaidDiscount,
		})),
		[
			{ title: 'Oil + 30 Patches', price: 689, mrp: 999, prepaidPrice: 589 },
			{ title: 'Oil + 60 Patches', price: 989, mrp: 1998, prepaidPrice: 889 },
		],
	);
	assert.match(orders, /prepaidDiscount: variant\.prepaidDiscount/);
	assert.match(orders, /return configured/);
	assert.match(checkout, /state\.prepaidDiscount/);
	assert.match(productPage, /isPatchKit && \(/);
	assert.match(productPage, /id="jv-patch-kit-facts"/);
	assert.match(productPage, /data-patch-count=\{isPatchKit \? \(i \+ 1\) \* 30 : undefined\}/);
	assert.match(productPage, /data-oil-ml=\{isPatchKit \? \(i \+ 1\) \* 30 : undefined\}/);
	assert.match(productPage, /patchKitCountEl\.textContent = patchCount/);
	assert.match(productPage, /patchKitOilAmountEl\.textContent = oilAmount/);
	assert.match(productPage, /isPatchKit \? 'w-full flex-nowrap' : 'flex-wrap'/);
	assert.match(productPage, /whitespace-nowrap text-\[12px\]/);
	assert.match(productPage, /isPatchKit \? `Pack of \$\{index \+ 1\}` : variant\.title/);
	assert.match(productPage, /min-h-\[3\.5rem\]/);
	assert.match(productPage, /max-w-\[21rem\]/);
});

test('Sugar Control Powder is a single-option product with exact COD and prepaid prices', () => {
	const products = JSON.parse(readFileSync(new URL('../src/data/products.json', import.meta.url), 'utf8'));
	const page = readFileSync(new URL('../src/pages/products/[slug].astro', import.meta.url), 'utf8');
	const product = products.find((entry: { slug?: string }) => entry.slug === 'sugar-control-powder');
	assert.ok(product);
	assert.equal(product.title, 'Sugar Control Powder');
	assert.deepEqual(product.images, [
		'/products/sugar-control-powder-studio-v3.webp',
		'/products/sugar-control-powder-routine-v3.webp',
		'/products/sugar-control-powder-ingredients-v3.webp',
		'/products/sugar-control-powder-features-v3.webp',
		'/products/sugar-control-powder-offer-v3.webp',
	]);
	assert.equal(product.variants.length, 1);
	assert.deepEqual(product.variants[0], {
		id: 202608080001,
		title: 'Standard',
		price: 699,
		mrp: 1398,
		available: true,
		grams: 100,
		sku: 'JV-SCP-1',
		prepaidDiscount: 100,
	});
	assert.equal(product.variants[0].price - product.variants[0].prepaidDiscount, 599);
	assert.equal(Math.round((1 - product.variants[0].price / product.variants[0].mrp) * 100), 50);
	assert.equal((product.descriptionHtml.match(/<img /g) || []).length, 2);
	assert.match(product.descriptionHtml, /routine-v2\.webp/);
	assert.match(product.descriptionHtml, /highlights-v2\.webp/);
	assert.doesNotMatch(product.descriptionHtml, /pack of|\b\d+\s*(?:g|gram|grams)\b/i);
	assert.match(page, /isPortraitProduct \? 'bg-white object-contain' : 'object-cover'/);
});

test('catalog writes are authenticated, bounded, canonical and clean up failed uploads', () => {
	const endpoint = readFileSync(new URL('../src/pages/api/admin/products.ts', import.meta.url), 'utf8');
	const helper = readFileSync(new URL('../src/lib/catalog-images.ts', import.meta.url), 'utf8');
	assert.match(endpoint, /if \(!isAuthed\(request\)\)/);
	assert.match(endpoint, /MAX_IMAGES = 8/);
	assert.match(helper, /MAX_SOURCE_IMAGE_BYTES = 20 \* 1024 \* 1024/);
	assert.match(helper, /image\/heic/);
	assert.match(endpoint, /bundledCatalog\.some/);
	assert.match(endpoint, /INSERT INTO catalog_products/);
	assert.match(helper, /catalog_image_chunks/);
	assert.match(endpoint, /deleteCatalogImage/);
	assert.match(endpoint, /dryRun/);
	assert.match(endpoint, /operation === 'replace_images'/);
	assert.match(endpoint, /operation === 'update_images'/);
	assert.match(endpoint, /gallery_order/);
	assert.match(endpoint, /optimizeAndStoreCatalogImage/);
	assert.match(endpoint, /UPDATE catalog_products SET images_json=/);
	assert.match(endpoint, /bundled\.descriptionHtml/);
	assert.match(endpoint, /hostedImageIds\(existing\.images_json\)/);
	assert.match(endpoint, /The existing gallery was kept|existing gallery was kept/);
});

test('owner image uploads are normalized once and description images have a direct upload API', () => {
	const helper = readFileSync(new URL('../src/lib/catalog-images.ts', import.meta.url), 'utf8');
	const endpoint = readFileSync(new URL('../src/pages/api/admin/catalog-assets.ts', import.meta.url), 'utf8');
	assert.match(helper, /format: 'image\/webp'/);
	assert.match(helper, /purpose === 'gallery' \? 1440 : 1080/);
	assert.match(helper, /fit: 'scale-down'/);
	assert.match(helper, /cleanupAbandonedCatalogImages/);
	assert.match(endpoint, /if \(!isAuthed\(request\)\)/);
	assert.match(endpoint, /optimizeAndStoreCatalogImage\(env\.DB, env\.IMAGES, file, 'description'\)/);
	assert.match(endpoint, /dry_run/);
});

test('uploaded description images receive mobile responsive sources and lazy priority', () => {
	const url = '/api/catalog/image/0123456789abcdef0123456789abcdef';
	const html = optimizeDescriptionImages(`<img src="${url}" alt="Benefit">`);
	assert.match(html, /src="\/api\/catalog\/image\/0123456789abcdef0123456789abcdef\?width=900"/);
	assert.match(html, /\?width=480 480w/);
	assert.match(html, /\?width=720 720w/);
	assert.match(html, /loading="lazy"/);
	assert.match(html, /fetchpriority="low"/);
});

test('product-page editor is draft-first, revisioned, authenticated and atomic', () => {
	const endpoint = readFileSync(new URL('../src/pages/api/admin/product-editor.ts', import.meta.url), 'utf8');
	const migration = readFileSync(new URL('../migrations/0029_catalog_page_editor.sql', import.meta.url), 'utf8');
	assert.match(endpoint, /if \(!isAuthed\(request\)\)/);
	assert.match(endpoint, /operation === 'save_draft'/);
	assert.match(endpoint, /operation === 'publish_draft'/);
	assert.match(endpoint, /operation === 'rollback_revision'/);
	assert.match(endpoint, /env\.DB\.batch/);
	assert.match(endpoint, /fingerprint\(current\.editor\)/);
	assert.match(endpoint, /sanitizeCatalogHtml/);
	assert.match(endpoint, /MAX_REVISIONS = 20/);
	assert.match(migration, /catalog_product_drafts/);
	assert.match(migration, /catalog_product_revisions/);
	assert.match(migration, /page_json/);
});

test('prepaid recovery is authenticated, Cashfree-verified and preserves unresolved attempts', () => {
	const endpoint = readFileSync(new URL('../src/pages/api/admin/cashfree-reconcile.ts', import.meta.url), 'utf8');
	const reconciler = readFileSync(new URL('../src/lib/cashfree-order.ts', import.meta.url), 'utf8');
	const webhook = readFileSync(new URL('../src/pages/api/cashfree/webhook.ts', import.meta.url), 'utf8');
	assert.match(endpoint, /if \(!isAuthed\(request\)\)/);
	assert.match(reconciler, /fetchCashfreeOrder/);
	assert.match(reconciler, /order_status/);
	assert.match(reconciler, /state !== 'paid'/);
	assert.match(reconciler, /paymentProvider: 'cashfree'/);
	assert.match(reconciler, /status='processing'/);
	assert.doesNotMatch(webhook, /DELETE FROM pending_payments/);
});
