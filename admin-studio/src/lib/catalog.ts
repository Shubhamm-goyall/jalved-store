import products from '../../../src/data/products.json';
import { normalizeCatalogPageConfig, type CatalogEditorProduct, type CatalogPageConfig } from '../../../src/lib/catalog-page';
import { sourceDb } from './source';
import { reliableRead } from './reliable-read';

export type CatalogVariant = { id: number; title: string; price: number; mrp: number | null; available: boolean; grams: number; sku: string; prepaidDiscount?: number };
export type CatalogProduct = {
	slug: string;
	title: string;
	vendor: string;
	tags: string[];
	images: string[];
	variants: CatalogVariant[];
	published_at: string;
	descriptionHtml: string;
	pageConfig: CatalogPageConfig;
	updatedAt?: string;
	published?: boolean;
	source?: 'bundled' | 'admin';
};

export const catalog = (products as Array<Omit<CatalogProduct, 'published' | 'source' | 'pageConfig'> & { pageConfig?: CatalogPageConfig }>).map((product) => ({
	...product,
	pageConfig: normalizeCatalogPageConfig(product.pageConfig, product.title),
	published: true,
	source: 'bundled' as const,
}));

export function storefrontImage(path: string, width: 160 | 480 = 160): string {
	const sized = /^\/api\/catalog\/image\/[a-z0-9_-]{20,100}$/i.test(path) ? `${path}?width=${width}` : path;
	return `https://jalveda.store${sized}`;
}

// descriptionHtml stores img src values as storefront-relative paths (e.g. "/desc/...").
// Rewrite them to absolute storefront URLs before server-rendering so the browser never
// requests the path against the Admin Studio's own origin (product-detail.js does the same
// rewrite client-side via descriptionDisplayUrl, but only after the initial paint).
export function rewriteDescriptionImages(html: string): string {
	return html.replace(/(<img\b[^>]*?\bsrc=)(["'])\/(?!\/)/gi, (_match, prefix, quote) => `${prefix}${quote}https://jalveda.store/`);
}

type ProductRow = {
	slug: string; title: string; description_html: string; vendor: string; tags_json: string;
	images_json: string; variants_json: string; published: number; created_at: string;
	page_json: string; updated_at: string;
};

function array<T>(value: string): T[] {
	try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; }
	catch { return []; }
}

function fromRow(row: ProductRow): CatalogProduct | null {
	const images = array<string>(row.images_json).filter((value) => typeof value === 'string');
	const variants = array<CatalogVariant>(row.variants_json);
	if (!row.slug || !row.title || images.length === 0 || variants.length === 0) return null;
	return {
		slug: row.slug, title: row.title, vendor: row.vendor || 'JalVed Store',
		tags: array<string>(row.tags_json), images, variants,
		descriptionHtml: row.description_html || '',
		pageConfig: normalizeCatalogPageConfig((() => { try { return JSON.parse(row.page_json || '{}'); } catch { return {}; } })(), row.title),
		published_at: row.created_at, updatedAt: row.updated_at, published: row.published === 1, source: 'admin',
	};
}

export async function loadCatalog(includeDrafts = true, freshMs = 30_000): Promise<CatalogProduct[]> {
	let dynamic: CatalogProduct[] = [];
	try {
		const snapshot = await reliableRead(`catalog:${includeDrafts ? 'all' : 'published'}`, () => sourceDb().all<ProductRow>(
			`SELECT slug,title,description_html,vendor,tags_json,images_json,variants_json,published,created_at,updated_at,page_json
			 FROM catalog_products ${includeDrafts ? '' : 'WHERE published=1'} ORDER BY created_at DESC`
		), { freshMs, persist: true });
		const rows = snapshot.value;
		dynamic = rows.map(fromRow).filter((product): product is CatalogProduct => !!product);
	} catch {}
	const dynamicSlugs = new Set(dynamic.map((product) => product.slug));
	return [...dynamic, ...catalog.filter((product) => !dynamicSlugs.has(product.slug))];
}

export type ProductRevisionSummary = { id: number; reason: string; createdAt: string; title: string };
export type ProductEditorState = { draft: CatalogEditorProduct | null; draftUpdatedAt: string | null; revisions: ProductRevisionSummary[] };

export async function loadProductEditorState(slug: string): Promise<ProductEditorState> {
	try {
		const [draftRows, revisionRows] = await sourceDb().batch<{
			draft_json?: string; updated_at?: string; id?: number; reason?: string; created_at?: string; snapshot_json?: string;
		}>([
			{ sql: `SELECT draft_json,updated_at FROM catalog_product_drafts WHERE slug=? LIMIT 1`, values: [slug] },
			{ sql: `SELECT id,reason,created_at,snapshot_json FROM catalog_product_revisions WHERE slug=? ORDER BY id DESC LIMIT 20`, values: [slug] },
		]);
		const draftRow = draftRows[0];
		let draft: CatalogEditorProduct | null = null;
		if (draftRow?.draft_json) {
			try { draft = JSON.parse(draftRow.draft_json) as CatalogEditorProduct; } catch { draft = null; }
		}
		const revisions = revisionRows.flatMap((row) => {
			if (!row.id || !row.created_at) return [];
			let title = 'Previous live version';
			try { title = String((JSON.parse(row.snapshot_json || '{}') as { title?: string }).title || title); } catch {}
			return [{ id: row.id, reason: row.reason || 'publish', createdAt: row.created_at, title }];
		});
		return { draft, draftUpdatedAt: draftRow?.updated_at || null, revisions };
	} catch {
		return { draft: null, draftUpdatedAt: null, revisions: [] };
	}
}
