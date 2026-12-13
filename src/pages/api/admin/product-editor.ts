import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import { bundledCatalog } from '../../../lib/catalog';
import { parseEditedCatalogVariants, sanitizeCatalogHtml } from '../../../lib/catalog-admin';
import { normalizeCatalogPageConfig, type CatalogEditorProduct } from '../../../lib/catalog-page';
import { isAuthed } from '../../../lib/admin-auth';
import { storefrontHtmlCacheKey } from '../../../lib/storefront-cache';

export const prerender = false;

const MAX_PAYLOAD_BYTES = 220_000;
const MAX_REVISIONS = 20;

type ProductRow = {
	slug: string;
	title: string;
	description_html: string;
	vendor: string;
	tags_json: string;
	images_json: string;
	variants_json: string;
	page_json: string;
	published: number;
	updated_at: string;
};

type StoredDraft = CatalogEditorProduct & { schemaVersion: 1 };

function clean(value: unknown, max: number): string {
	return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function stringArray(value: string): string[] {
	try {
		const parsed = JSON.parse(value);
		return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
	} catch { return []; }
}

function object(value: string): unknown {
	try { return JSON.parse(value); } catch { return {}; }
}

function editorFromRow(row: ProductRow): StoredDraft {
	return {
		schemaVersion: 1,
		slug: row.slug,
		title: row.title,
		vendor: row.vendor,
		tags: stringArray(row.tags_json),
		descriptionHtml: row.description_html,
		variants: parseEditedCatalogVariants(object(row.variants_json)),
		pageConfig: normalizeCatalogPageConfig(object(row.page_json), row.title),
	};
}

function editorFromBundled(slug: string): StoredDraft | null {
	const product = bundledCatalog.find((entry) => entry.slug === slug);
	if (!product) return null;
	return {
		schemaVersion: 1,
		slug: product.slug,
		title: product.title,
		vendor: product.vendor || 'JalVed Store',
		tags: product.tags || [],
		descriptionHtml: product.descriptionHtml || '',
		variants: parseEditedCatalogVariants(product.variants),
		pageConfig: normalizeCatalogPageConfig(product.pageConfig, product.title),
	};
}

function parseDraftPayload(raw: string, expectedSlug: string): StoredDraft {
	if (!raw || new TextEncoder().encode(raw).byteLength > MAX_PAYLOAD_BYTES) throw new Error('The product draft is too large.');
	let source: Record<string, unknown>;
	try { source = JSON.parse(raw) as Record<string, unknown>; }
	catch { throw new Error('The product draft is not valid JSON.'); }
	const slug = clean(source.slug, 100).toLowerCase();
	if (!slug || slug !== expectedSlug) throw new Error('The product URL does not match this editor.');
	const title = clean(source.title, 160);
	if (title.length < 3) throw new Error('Product name must be at least 3 characters.');
	const vendor = clean(source.vendor, 120) || 'JalVed Store';
	const tags = (Array.isArray(source.tags) ? source.tags : []).map((tag) => clean(tag, 80)).filter(Boolean).slice(0, 20);
	const descriptionHtml = sanitizeCatalogHtml(clean(source.descriptionHtml, 100_000));
	const variants = parseEditedCatalogVariants(source.variants);
	if (!variants.some((variant) => variant.available)) throw new Error('At least one variant must be available.');
	return {
		schemaVersion: 1,
		slug,
		title,
		vendor,
		tags,
		descriptionHtml,
		variants,
		pageConfig: normalizeCatalogPageConfig(source.pageConfig, title),
	};
}

async function fingerprint(product: StoredDraft): Promise<string> {
	const encoded = new TextEncoder().encode(JSON.stringify(product));
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded));
	return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function currentProduct(slug: string): Promise<{ editor: StoredDraft; row: ProductRow | null; images: string[]; published: number } | null> {
	const row = await env.DB.prepare(
		`SELECT slug,title,description_html,vendor,tags_json,images_json,variants_json,page_json,published,updated_at
		 FROM catalog_products WHERE slug=? LIMIT 1`
	).bind(slug).first<ProductRow>();
	if (row) return { editor: editorFromRow(row), row, images: stringArray(row.images_json), published: row.published };
	const bundled = bundledCatalog.find((entry) => entry.slug === slug);
	const editor = editorFromBundled(slug);
	return bundled && editor ? { editor, row: null, images: bundled.images, published: 1 } : null;
}

function invalidate(origin: string, slug: string): void {
	for (const path of ['/', `/products/${slug}/`]) {
		try { waitUntil(caches.default.delete(storefrontHtmlCacheKey(origin, path))); } catch {}
	}
}

function productWriteStatement(product: StoredDraft, images: string[], published: number) {
	return env.DB.prepare(
		`INSERT INTO catalog_products (slug,title,description_html,vendor,tags_json,images_json,variants_json,page_json,published)
		 VALUES (?,?,?,?,?,?,?,?,?)
		 ON CONFLICT(slug) DO UPDATE SET
		 title=excluded.title,description_html=excluded.description_html,vendor=excluded.vendor,
		 tags_json=excluded.tags_json,variants_json=excluded.variants_json,page_json=excluded.page_json,
		 published=excluded.published,updated_at=datetime('now')`
	).bind(
		product.slug, product.title, product.descriptionHtml, product.vendor,
		JSON.stringify(product.tags), JSON.stringify(images), JSON.stringify(product.variants),
		JSON.stringify(product.pageConfig), published,
	);
}

export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
	let form: FormData;
	try { form = await request.formData(); }
	catch { return Response.json({ ok: false, error: 'Invalid form submission.' }, { status: 400 }); }
	const operation = clean(form.get('operation'), 40);
	const slug = clean(form.get('slug'), 100).toLowerCase();
	if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return Response.json({ ok: false, error: 'A valid product slug is required.' }, { status: 400 });

	try {
		const current = await currentProduct(slug);
		if (!current) return Response.json({ ok: false, error: 'Product was not found.' }, { status: 404 });

		if (operation === 'save_draft') {
			const draft = parseDraftPayload(String(form.get('payload') || ''), slug);
			const baseFingerprint = await fingerprint(current.editor);
			await env.DB.prepare(
				`INSERT INTO catalog_product_drafts (slug,draft_json,base_updated_at) VALUES (?,?,?)
				 ON CONFLICT(slug) DO UPDATE SET draft_json=excluded.draft_json,base_updated_at=excluded.base_updated_at,updated_at=datetime('now')`
			).bind(slug, JSON.stringify(draft), baseFingerprint).run();
			return Response.json({ ok: true, slug, draft: true, message: 'Private draft saved. The live page was not changed.' });
		}

		if (operation === 'discard_draft') {
			await env.DB.prepare(`DELETE FROM catalog_product_drafts WHERE slug=?`).bind(slug).run();
			return Response.json({ ok: true, slug, discarded: true });
		}

		if (operation === 'publish_draft') {
			const row = await env.DB.prepare(`SELECT draft_json,base_updated_at FROM catalog_product_drafts WHERE slug=? LIMIT 1`)
				.bind(slug).first<{ draft_json: string; base_updated_at: string }>();
			if (!row) return Response.json({ ok: false, error: 'No private draft exists for this product.' }, { status: 404 });
			const draft = parseDraftPayload(row.draft_json, slug);
			const currentFingerprint = await fingerprint(current.editor);
			if (row.base_updated_at && row.base_updated_at !== currentFingerprint) {
				return Response.json({ ok: false, error: 'The live product changed after this draft was created. Reload the editor and review the latest live version before publishing.' }, { status: 409 });
			}
			await env.DB.batch([
				env.DB.prepare(`INSERT INTO catalog_product_revisions (slug,snapshot_json,reason) VALUES (?,?,?)`).bind(slug, JSON.stringify(current.editor), 'publish'),
				productWriteStatement(draft, current.images, current.published),
				env.DB.prepare(`DELETE FROM catalog_product_drafts WHERE slug=?`).bind(slug),
				env.DB.prepare(`DELETE FROM catalog_product_revisions WHERE slug=? AND id NOT IN (SELECT id FROM catalog_product_revisions WHERE slug=? ORDER BY id DESC LIMIT ?)`)
					.bind(slug, slug, MAX_REVISIONS),
			]);
			invalidate(new URL(request.url).origin, slug);
			return Response.json({ ok: true, slug, published: true, url: `/products/${slug}/` });
		}

		if (operation === 'rollback_revision') {
			const revisionId = Number(form.get('revision_id'));
			if (!Number.isSafeInteger(revisionId) || revisionId <= 0) throw new Error('Choose a valid revision.');
			const revision = await env.DB.prepare(`SELECT snapshot_json FROM catalog_product_revisions WHERE id=? AND slug=? LIMIT 1`)
				.bind(revisionId, slug).first<{ snapshot_json: string }>();
			if (!revision) return Response.json({ ok: false, error: 'Revision was not found.' }, { status: 404 });
			const restored = parseDraftPayload(revision.snapshot_json, slug);
			await env.DB.batch([
				env.DB.prepare(`INSERT INTO catalog_product_revisions (slug,snapshot_json,reason) VALUES (?,?,?)`).bind(slug, JSON.stringify(current.editor), 'rollback'),
				productWriteStatement(restored, current.images, current.published),
				env.DB.prepare(`DELETE FROM catalog_product_drafts WHERE slug=?`).bind(slug),
			]);
			invalidate(new URL(request.url).origin, slug);
			return Response.json({ ok: true, slug, restored: true, url: `/products/${slug}/` });
		}

		return Response.json({ ok: false, error: 'Unknown product editor operation.' }, { status: 400 });
	} catch (error) {
		console.error('[admin/product-editor] failed', { operation, slug, error });
		return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Product editor request failed.' }, { status: 400 });
	}
};
