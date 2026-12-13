import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('every authenticated workspace exposes global word search and calendar period controls', () => {
	const shell = read('../src/layouts/AppShell.astro');
	const dateRanges = read('../src/lib/date-range.ts');
	const script = read('../public/scripts/studio.js');
	assert.match(shell, /id="global-period"/);
	assert.match(shell, /REPORTING_PERIODS\.map/);
	assert.match(shell, /type="date"/);
	assert.match(shell, /searchableProducts\.map/);
	assert.match(script, /tokens\.every/);
	assert.match(script, /period\.value === 'custom'/);
	for (const label of ['Today', 'Yesterday', 'Today and yesterday', 'Last 7 days', 'Last 14 days', 'Last 28 days', 'Last 30 days', 'This week', 'Last week', 'This month', 'Last month']) {
		assert.match(dateRanges, new RegExp(`label: '${label}'`));
	}
});

test('recovery workspace exposes separate caller-ready COD and prepaid details', () => {
	const page = read('../src/pages/recovery.astro');
	const data = read('../src/lib/data.ts');
	const recovery = read('../src/lib/recovery-leads.ts');
	assert.match(page, /COD recovery/);
	assert.match(page, /Prepaid recovery/);
	assert.match(page, /href=\{`tel:\+91/);
	assert.match(page, /Full address/);
	assert.match(page, /Caller note/);
	assert.match(recovery, /FROM pending_payments p/);
	assert.match(recovery, /FROM abandoned_checkouts a/);
	assert.match(recovery, /NOT EXISTS \(SELECT 1 FROM orders o/);
	const lookupMigration = read('../../migrations/0028_recovery_phone_lookup.sql');
	assert.match(recovery, /normalizedOrderPhone/);
	assert.match(lookupMigration, /idx_orders_phone_last10/);
	assert.match(lookupMigration, /substr\(replace\(replace/);
	assert.match(recovery, /checkout_mode/);
	assert.match(data, /consolidateRecoveryLeads/);
	assert.match(page, /Anyone whose phone exists in orders/);
});

test('overview makes sessions and payment mix explicit; orders expose complete addresses', () => {
	const overview = read('../src/pages/index.astro');
	const orders = read('../src/pages/orders/index.astro');
	const data = read('../src/lib/data.ts');
	assert.match(overview, />Sessions</);
	assert.match(overview, />COD %</);
	assert.match(overview, />Prepaid %</);
	assert.match(orders, /View complete address/);
	assert.match(orders, /addressFor/);
	assert.match(data, /name,phone,address,landmark,city,state,pincode/);
});

test('D1 outage orders remain searchable in the independent read-only ledger', () => {
	const page = read('../src/pages/outage.astro');
	const ledger = read('../src/lib/outage-ledger.ts');
	const shell = read('../src/layouts/AppShell.astro');
	assert.match(page, /Independent recovery ledger/);
	assert.match(page, /Search product, customer, phone, address, PIN or reference/);
	assert.match(page, /View complete address/);
	assert.match(ledger, /ORDER_OUTAGE_LEDGER/);
	assert.match(ledger, /outage-order:v1:/);
	assert.doesNotMatch(ledger, /env\.DB|\.prepare\s*\(/);
	assert.match(shell, /href: '\/outage'/);
});

test('remembered login never writes credentials to browser-readable storage', () => {
	const login = read('../src/pages/login.astro');
	const loginScript = read('../public/scripts/login.js');
	assert.match(login, /autocomplete="username"/);
	assert.match(login, /autocomplete="current-password"/);
	assert.match(login, /name="remember"/);
	assert.doesNotMatch(`${login}\n${loginScript}`, /localStorage|sessionStorage|indexedDB/);
});

test('product creation is owner-only, complete, and uses the audited store proxy', () => {
	const page = read('../src/pages/products.astro');
	const script = read('../public/scripts/products.js');
	const detail = read('../src/pages/products/[slug].astro');
	const detailScript = read('../public/scripts/product-detail.js');
	const actions = read('../src/lib/store-actions.ts');
	assert.match(page, /studioSession\?\.role === 'owner'/);
	assert.match(page, /loadCatalog\(isOwner\)/);
	for (const field of ['title', 'slug', 'vendor', 'tags', 'description', 'images', 'variant_title', 'variant_price', 'variant_mrp', 'variant_sku', 'variant_grams', 'variant_available', 'published']) {
		assert.match(`${page}\n${script}`, new RegExp(`(?:name=\\"${field}\\"|name=\\\\"${field}\\\\")`));
	}
	assert.match(script, /api\/actions\/product-create/);
	assert.match(script, /dry_run/);
	assert.match(page, /product-upload-self-test/);
	assert.match(script, /api\/actions\/product-publish/);
	assert.match(actions, /'product-create': \{ path: '\/api\/admin\/products'/);
	assert.match(actions, /'product-publish': \{ path: '\/api\/admin\/products'/);
	assert.match(actions, /'product-images': \{ path: '\/api\/admin\/products'/);
	assert.match(actions, /'product-content-images': \{ path: '\/api\/admin\/catalog-assets'/);
	assert.match(actions, /'product-editor': \{ path: '\/api\/admin\/product-editor'/);
	assert.match(detail, /Product gallery/);
	assert.match(detail, /name="slug" value=\{product\.slug\}/);
	assert.match(detail, /name="images"/);
	assert.match(detail, /Save gallery live/);
	assert.match(detailScript, /api\/actions\/product-images/);
	assert.match(detailScript, /update_images/);
	assert.match(detailScript, /gallery_order/);
	assert.doesNotMatch(actions, /\.prepare\s*\(|env\.DB/);
});

test('owner product studio edits the complete conversion page with draft preview and rollback', () => {
	const detail = read('../src/pages/products/[slug].astro');
	const script = read('../public/scripts/product-detail.js');
	const catalog = read('../src/lib/catalog.ts');
	for (const section of ['Content', 'Pricing & variants', 'Conversion', 'Reviews & FAQ', 'SEO', 'History']) assert.match(detail, new RegExp(section.replace(/[&]/g, '&amp;|&')));
	for (const field of ['title', 'subtitle', 'vendor', 'tags', 'promoBadge', 'descriptionHtml', 'variantLabel', 'codButtonLabel', 'prepaidButtonLabel', 'seoTitle', 'seoDescription', 'reviewsHeading', 'faqHeading', 'readyHeading']) assert.match(`${detail}\n${script}`, new RegExp(field));
	for (const feature of ['Save private draft', 'Publish changes', 'Instant mobile preview', 'Automatic revision history', 'URL is intentionally locked']) assert.match(detail, new RegExp(feature));
	assert.match(script, /save_draft/);
	assert.match(script, /publish_draft/);
	assert.match(script, /rollback_revision/);
	assert.match(detail, /one visual canvas/);
	assert.match(detail, /contenteditable="true"/);
	assert.match(detail, /Paste screenshots\/photos directly/);
	assert.match(script, /clipboardData/);
	assert.match(script, /api\/actions\/product-content-images/);
	assert.doesNotMatch(detail, /Add image URL/);
	assert.match(script, /beforeunload/);
	assert.match(script, /safeDescriptionPreview/);
	assert.match(catalog, /loadProductEditorState/);
});

test('products include the bundled patch kit, product AOV, and percentage variant split', () => {
	const bundled = JSON.parse(readFileSync(new URL('../../src/data/products.json', import.meta.url), 'utf8')) as Array<{ slug?: string }>;
	const catalog = read('../src/lib/catalog.ts');
	const products = read('../src/pages/products.astro');
	const detail = read('../src/pages/products/[slug].astro');
	const data = read('../src/lib/data.ts');
	assert.ok(bundled.some((product) => product.slug === 'sugar-balance-nabhi-patch-kit'));
	assert.ok(bundled.some((product) => product.slug === 'sugar-control-powder'));
	assert.match(catalog, /import products from '\.\.\/\.\.\/\.\.\/src\/data\/products\.json'/);
	assert.match(products, />AOV</);
	assert.match(products, /stats\?\.aov/);
	assert.match(detail, />Average order value</);
	assert.match(detail, />Variant split</);
	assert.match(detail, />Order split</);
	assert.match(detail, /rowOrders\/variantOrders\*100/);
	assert.match(data, /COALESCE\(AVG\(total\),0\) aov/);
	assert.match(data, /COALESCE\(AVG\(o\.total\),0\) aov/);
});

test('operations leave Admin Studio and require the separate storefront Owner Panel', () => {
	const shell = read('../src/layouts/AppShell.astro');
	const bridge = read('../src/pages/operations.astro');
	const ownerPage = read('../../src/pages/owner/index.astro');
	const ownerScript = read('../../public/scripts/owner-panel.js');
	assert.doesNotMatch(shell, /key: 'operations'/);
	assert.match(shell, /href="\/owner\/"/);
	assert.match(bridge, /Astro\.redirect\('\/owner\/'/);
	assert.match(ownerPage, /data-owner-action="cashfree-reconcile"/);
	assert.match(ownerScript, /action === 'cashfree-reconcile'/);
});

test('Owner Panel exposes encrypted multi-account Nimbus routing and account webhooks', () => {
	const page = read('../../src/pages/owner/index.astro');
	const script = read('../../public/scripts/owner-panel.js');
	const accounts = read('../../src/lib/nimbus-accounts.ts');
	const migration = read('../../migrations/0027_nimbus_multi_account_owner_panel.sql');
	assert.match(page, /Product → Nimbus routing/);
	assert.match(page, /account-webhook/);
	assert.match(page, /Populate old orders/);
	assert.match(page, /Test Hindi transliteration/);
	assert.match(script, /crypto\.getRandomValues/);
	assert.match(script, /save-routes/);
	assert.match(script, /nimbus-backfill/);
	assert.match(accounts, /encryptOwnerSecret/);
	assert.match(accounts, /different Nimbus accounts/);
	assert.match(migration, /nimbus_product_routes/);
	assert.match(migration, /nimbus_account_id/);
	assert.doesNotMatch(`${page}\n${script}`, /localStorage|sessionStorage/);
});

test('Admin Studio is mounted under the /adminstudio production path', () => {
	const config = read('../astro.config.mjs');
	const wrangler = read('../wrangler.jsonc');
	const shell = read('../src/layouts/AppShell.astro');
	assert.match(config, /base:\s*'\/adminstudio'/);
	assert.match(wrangler, /jalveda\.store\/adminstudio\/\*/);
	assert.match(shell, /studioPath/);
});

test('checkout intelligence exposes the exact form journey funnel and product conversion', () => {
	const page = read('../src/pages/checkout.astro');
	const data = read('../src/lib/data.ts');
	assert.match(page, />Form opened</);
	assert.match(page, />Completed form</);
	assert.match(page, />Purchased</);
	assert.match(page, />Form conversion</);
	assert.match(page, /Opened → completed/);
	assert.match(page, /Completed → purchased/);
	assert.match(page, /Form conversion by product/);
	assert.match(page, /Prepaid is counted only after server verification by the payment gateway/);
	assert.match(data, /FROM checkout_form_funnels f/);
	assert.match(data, /opened_at/);
	assert.match(data, /filled_at/);
	assert.match(data, /purchased_at/);
	assert.match(data, /COUNT\(DISTINCT f\.browser_id\)/);
	assert.match(data, /rangeCondition\(range, 'f', 'opened_at'\)/);
});

test('analytics avoids loading the full checkout workspace and slow navigations stay visible', () => {
	const analytics = read('../src/pages/analytics.astro');
	const shell = read('../src/layouts/AppShell.astro');
	const script = read('../public/scripts/studio.js');
	assert.doesNotMatch(analytics, /getCheckoutIntelligence/);
	assert.match(analytics, /mergeDailySeries\(\[daily\]\)/);
	assert.match(shell, /studio-navigation-status/);
	assert.match(script, /The source is taking longer than usual/);
	assert.match(script, /window\.JVStudioNavigation/);
});

test('phone layout exposes every workspace and prevents iPhone focus zoom', () => {
	const shell = read('../src/layouts/AppShell.astro');
	const styles = read('../src/styles/global.css');
	assert.match(shell, /mobile-workspace-menu/);
	assert.match(shell, /All Admin Studio tabs/);
	assert.match(shell, /visibleSections\.flatMap/);
	assert.match(shell, /mobile-workspace-link/);
	assert.match(styles, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\), select, textarea, \.input, \.select, \.command-input \{ font-size: 16px !important; \}/);
	assert.match(styles, /touch-action: manipulation/);
	assert.doesNotMatch(shell, /user-scalable\s*=\s*no|maximum-scale\s*=\s*1/);
});
