import { env } from 'cloudflare:workers';
import bundledProducts from '../data/products.json';
import type { Product, Variant } from './format';
import { parseCatalogPageConfig } from './catalog-page';

type CatalogRow = {
	slug: string;
	title: string;
	description_html: string;
	vendor: string;
	tags_json: string;
	images_json: string;
	variants_json: string;
	published: number;
	created_at: string;
	updated_at: string;
	page_json: string;
};

export type CatalogProduct = Product & { published?: boolean; source?: 'bundled' | 'admin' };
export const bundledCatalog = (bundledProducts as Product[]).map((product) => ({
	...product,
	published: true,
	source: 'bundled' as const,
}));

function stringArray(value: string): string[] {
	try {
		const parsed = JSON.parse(value);
		return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0) : [];
	} catch {
		return [];
	}
}

function variants(value: string): Variant[] {
	try {
		const parsed = JSON.parse(value);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((variant) =>
			variant && Number.isSafeInteger(variant.id) && typeof variant.title === 'string' &&
			Number.isFinite(variant.price) && variant.price >= 0
		) as Variant[];
	} catch {
		return [];
	}
}

function productFromRow(row: CatalogRow): CatalogProduct | null {
	const images = stringArray(row.images_json);
	const productVariants = variants(row.variants_json);
	if (!row.slug || !row.title || images.length === 0 || productVariants.length === 0) return null;
	return {
		slug: row.slug,
		title: row.title,
		descriptionHtml: row.description_html || '',
		vendor: row.vendor || 'JalVed Store',
		tags: stringArray(row.tags_json),
		images,
		variants: productVariants,
		published_at: row.created_at,
		pageConfig: parseCatalogPageConfig(row.page_json, row.title),
		published: row.published === 1,
		source: 'admin',
	};
}

export async function getCatalog(options: { includeDrafts?: boolean } = {}): Promise<CatalogProduct[]> {
	let dynamic: CatalogProduct[] = [];
	try {
		const result = await env.DB.prepare(
			`SELECT slug,title,description_html,vendor,tags_json,images_json,variants_json,published,created_at,updated_at,page_json
			 FROM catalog_products ${options.includeDrafts ? '' : 'WHERE published=1'} ORDER BY created_at DESC`
		).all<CatalogRow>();
		dynamic = (result.results || []).map(productFromRow).filter((product): product is CatalogProduct => !!product);
	} catch {
		// Builds and pre-migration local databases may not have the dynamic table.
		// The bundled catalog remains fully functional in that state.
	}
	const dynamicSlugs = new Set(dynamic.map((product) => product.slug));
	return [...dynamic, ...bundledCatalog.filter((product) => !dynamicSlugs.has(product.slug))];
}

export async function getProductBySlug(slug: string, options: { includeDrafts?: boolean } = {}): Promise<CatalogProduct | undefined> {
	const cleanSlug = slug.trim().toLowerCase();
	if (!cleanSlug) return undefined;
	try {
		const row = await env.DB.prepare(
			`SELECT slug,title,description_html,vendor,tags_json,images_json,variants_json,published,created_at,updated_at,page_json
			 FROM catalog_products WHERE slug=? ${options.includeDrafts ? '' : 'AND published=1'} LIMIT 1`
		).bind(cleanSlug).first<CatalogRow>();
		const dynamic = row ? productFromRow(row) : null;
		if (dynamic) return dynamic;
	} catch {}
	return bundledCatalog.find((product) => product.slug === cleanSlug);
}
