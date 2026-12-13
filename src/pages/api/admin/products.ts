import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import { bundledCatalog } from '../../../lib/catalog';
import { catalogDescriptionHtml, catalogSlug, parseCatalogVariants } from '../../../lib/catalog-admin';
import {
	catalogImageId,
	deleteCatalogImage,
	optimizeAndStoreCatalogImage,
	validateCatalogImage,
	type StoredCatalogImage,
} from '../../../lib/catalog-images';
import { isAuthed } from '../../../lib/admin-auth';
import { storefrontHtmlCacheKey } from '../../../lib/storefront-cache';

export const prerender = false;

const MAX_IMAGES = 8;
const MAX_TOTAL_IMAGE_BYTES = 48 * 1024 * 1024;

type ProductRow = {
	slug: string;
	title: string;
	description_html: string;
	vendor: string;
	tags_json: string;
	images_json: string;
	variants_json: string;
	published: number;
};

function text(form: FormData, key: string, max: number): string {
	return String(form.get(key) || '').trim().slice(0, max);
}

function imageFiles(form: FormData): File[] {
	return form.getAll('images').filter((value): value is File => value instanceof File && value.size > 0);
}

function validateImageFiles(files: File[], minimum = 1): Response | null {
	if (files.length < minimum || files.length > MAX_IMAGES) {
		return Response.json({ ok: false, error: `Upload between ${minimum} and ${MAX_IMAGES} product images.` }, { status: 400 });
	}
	let totalBytes = 0;
	for (const file of files) {
		totalBytes += file.size;
		try { validateCatalogImage(file); }
		catch (error) { return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Unsupported image.' }, { status: 415 }); }
	}
	if (totalBytes > MAX_TOTAL_IMAGE_BYTES) return Response.json({ ok: false, error: 'Product images exceed the 48 MB total upload limit.' }, { status: 413 });
	return null;
}

function hostedImageIds(imagesJson: string): string[] {
	try {
		const images = JSON.parse(imagesJson);
		if (!Array.isArray(images)) return [];
		return images.flatMap((image) => {
			const id = typeof image === 'string' ? catalogImageId(image) : null;
			return id ? [id] : [];
		});
	} catch {
		return [];
	}
}

function invalidate(origin: string, slug: string): void {
	for (const path of ['/', `/products/${slug}/`]) {
		try { waitUntil(caches.default.delete(storefrontHtmlCacheKey(origin, path))); } catch {}
	}
}

type GalleryOrderEntry = { type: 'existing' | 'new'; index: number };

function parseGalleryOrder(raw: string, currentImages: string[], files: File[]): GalleryOrderEntry[] {
	let value: unknown;
	try { value = JSON.parse(raw); }
	catch { throw new Error('The image order is invalid. Reload the editor and try again.'); }
	if (!Array.isArray(value) || value.length < 1 || value.length > MAX_IMAGES) {
		throw new Error(`Keep between 1 and ${MAX_IMAGES} gallery images.`);
	}
	const seenExisting = new Set<number>();
	const seenNew = new Set<number>();
	const order = value.map((entry): GalleryOrderEntry => {
		const row = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
		const type = row.type === 'new' ? 'new' : row.type === 'existing' ? 'existing' : null;
		const index = Number(row.index);
		if (!type || !Number.isSafeInteger(index) || index < 0) throw new Error('The image order contains an invalid item.');
		if (type === 'existing') {
			if (index >= currentImages.length || seenExisting.has(index)) throw new Error('A current gallery image is missing or repeated.');
			seenExisting.add(index);
		} else {
			if (index >= files.length || seenNew.has(index)) throw new Error('A new gallery image is missing or repeated.');
			seenNew.add(index);
		}
		return { type, index };
	});
	if (seenNew.size !== files.length) throw new Error('Remove unused selected files and try again.');
	return order;
}

async function writeGallery(
	existing: ProductRow | null,
	bundled: (typeof bundledCatalog)[number] | undefined,
	slug: string,
	images: string[],
): Promise<void> {
	if (existing) {
		await env.DB.prepare(`UPDATE catalog_products SET images_json=?,updated_at=datetime('now') WHERE slug=?`)
			.bind(JSON.stringify(images), slug).run();
		return;
	}
	if (!bundled) throw new Error('Product was not found.');
	await env.DB.prepare(
		`INSERT INTO catalog_products (slug,title,description_html,vendor,tags_json,images_json,variants_json,published)
		 VALUES (?,?,?,?,?,?,?,1)`
	).bind(
		bundled.slug,
		bundled.title,
		bundled.descriptionHtml || '',
		bundled.vendor || 'JalVed Store',
		JSON.stringify(bundled.tags || []),
		JSON.stringify(images),
		JSON.stringify(bundled.variants),
	).run();
}

export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });

	let form: FormData;
	try { form = await request.formData(); }
	catch { return Response.json({ ok: false, error: 'Invalid form submission.' }, { status: 400 }); }

	const operation = text(form, 'operation', 20);
	if (operation === 'publish') {
		const publishSlug = catalogSlug(text(form, 'slug', 120));
		if (!publishSlug) return Response.json({ ok: false, error: 'Product slug is required.' }, { status: 400 });
		try {
			const result = await env.DB.prepare(
				`UPDATE catalog_products SET published=1,updated_at=datetime('now') WHERE slug=? AND published=0`
			).bind(publishSlug).run();
			if (!result.meta.changes) return Response.json({ ok: false, error: 'Draft product was not found.' }, { status: 404 });
			invalidate(new URL(request.url).origin, publishSlug);
			return Response.json({ ok: true, slug: publishSlug, published: true, url: `/products/${publishSlug}/` });
		} catch {
			return Response.json({ ok: false, error: 'Could not publish the product.' }, { status: 500 });
		}
	}

	if (operation === 'replace_images' || operation === 'update_images') {
		const replaceSlug = catalogSlug(text(form, 'slug', 120));
		if (!replaceSlug) return Response.json({ ok: false, error: 'Product slug is required.' }, { status: 400 });
		const bundled = bundledCatalog.find((product) => product.slug === replaceSlug);
		let existing: ProductRow | null = null;
		try {
			existing = await env.DB.prepare(
				`SELECT slug,title,description_html,vendor,tags_json,images_json,variants_json,published
				 FROM catalog_products WHERE slug=? LIMIT 1`
			).bind(replaceSlug).first<ProductRow>();
		} catch {
			return Response.json({ ok: false, error: 'Catalog storage is not ready. Apply the latest database migration first.' }, { status: 503 });
		}
		if (!existing && !bundled) return Response.json({ ok: false, error: 'Product was not found.' }, { status: 404 });

		const files = imageFiles(form);
		const validationError = validateImageFiles(files, operation === 'update_images' ? 0 : 1);
		if (validationError) return validationError;
		const currentImages = existing ? (() => {
			try { const parsed = JSON.parse(existing.images_json); return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : []; }
			catch { return []; }
		})() : (bundled?.images || []);
		let order: GalleryOrderEntry[];
		try {
			order = operation === 'update_images'
				? parseGalleryOrder(String(form.get('gallery_order') || ''), currentImages, files)
				: files.map((_, index) => ({ type: 'new' as const, index }));
		} catch (error) {
			return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Invalid image order.' }, { status: 400 });
		}

		const uploaded: StoredCatalogImage[] = [];
		try {
			for (const file of files) {
				uploaded.push(await optimizeAndStoreCatalogImage(env.DB, env.IMAGES, file, 'gallery'));
			}
			if (form.get('dry_run') === '1') {
				for (const asset of uploaded) await deleteCatalogImage(env.DB, asset.id);
				return Response.json({
					ok: true,
					dryRun: true,
					slug: replaceSlug,
					images: uploaded.length,
					originalBytes: uploaded.reduce((sum, asset) => sum + asset.originalBytes, 0),
					optimizedBytes: uploaded.reduce((sum, asset) => sum + asset.storedBytes, 0),
				});
			}

			const images = order.map((entry) => entry.type === 'existing' ? currentImages[entry.index] : uploaded[entry.index].url);
			await writeGallery(existing, bundled, replaceSlug, images);

			invalidate(new URL(request.url).origin, replaceSlug);
			const oldImageIds = existing ? hostedImageIds(existing.images_json) : [];
			const retained = new Set(images.map(catalogImageId).filter((id): id is string => !!id));
			const obsolete = oldImageIds.filter((id) => !retained.has(id));
			if (obsolete.length) {
				try { waitUntil(Promise.allSettled(obsolete.map((id) => deleteCatalogImage(env.DB, id))).then(() => undefined)); } catch {}
			}
			return Response.json({
				ok: true,
				slug: replaceSlug,
				images: images.length,
				url: `/products/${replaceSlug}/`,
				originalBytes: uploaded.reduce((sum, asset) => sum + asset.originalBytes, 0),
				optimizedBytes: uploaded.reduce((sum, asset) => sum + asset.storedBytes, 0),
			});
		} catch (error) {
			for (const asset of uploaded) {
				try { await deleteCatalogImage(env.DB, asset.id); } catch {}
			}
			console.error('[admin/products] image replacement failed', error);
			return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Image update failed. The existing gallery was kept.' }, { status: 500 });
		}
	}

	const title = text(form, 'title', 160);
	const slug = catalogSlug(text(form, 'slug', 120) || title);
	const vendor = text(form, 'vendor', 120) || 'JalVed Store';
	const description = text(form, 'description', 10000);
	const tags = text(form, 'tags', 1000).split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 20);
	const published = form.get('published') === '1';
	const dryRun = form.get('dry_run') === '1';
	if (title.length < 3) return Response.json({ ok: false, error: 'Product name must be at least 3 characters.' }, { status: 400 });
	if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return Response.json({ ok: false, error: 'Use a valid product slug.' }, { status: 400 });
	if (bundledCatalog.some((product) => product.slug === slug)) return Response.json({ ok: false, error: 'That product slug already exists.' }, { status: 409 });

	let variants: ReturnType<typeof parseCatalogVariants>;
	try {
		const random = crypto.getRandomValues(new Uint32Array(1))[0] % 1000;
		variants = parseCatalogVariants(form, Date.now() * 1000 + random);
	}
	catch (error) { return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Invalid variants.' }, { status: 400 }); }

	const files = imageFiles(form);
	const validationError = validateImageFiles(files);
	if (validationError) return validationError;

	let existing: unknown;
	try { existing = await env.DB.prepare('SELECT slug FROM catalog_products WHERE slug=?').bind(slug).first(); }
	catch {
		return Response.json({ ok: false, error: 'Catalog storage is not ready. Apply the latest database migration first.' }, { status: 503 });
	}
	if (existing) return Response.json({ ok: false, error: 'That product slug already exists.' }, { status: 409 });

	const uploaded: StoredCatalogImage[] = [];
	try {
		for (const file of files) {
			uploaded.push(await optimizeAndStoreCatalogImage(env.DB, env.IMAGES, file, 'gallery'));
		}
		if (dryRun) {
			for (const asset of uploaded) {
				await deleteCatalogImage(env.DB, asset.id);
				const remaining = await env.DB.prepare(`SELECT 1 found FROM catalog_image_chunks WHERE image_id=? LIMIT 1`).bind(asset.id).first();
				if (remaining) throw new Error('Dry-run image cleanup failed.');
			}
			return Response.json({ ok: true, dryRun: true, slug, title, variants: variants.length, images: uploaded.length });
		}
		const images = uploaded.map((asset) => asset.url);
		await env.DB.prepare(
			`INSERT INTO catalog_products (slug,title,description_html,vendor,tags_json,images_json,variants_json,published)
			 VALUES (?,?,?,?,?,?,?,?)`
		).bind(slug, title, catalogDescriptionHtml(description), vendor, JSON.stringify(tags), JSON.stringify(images), JSON.stringify(variants), published ? 1 : 0).run();
		invalidate(new URL(request.url).origin, slug);
		return Response.json({ ok: true, slug, title, published, url: published ? `/products/${slug}/` : null });
	} catch (error) {
		for (const asset of uploaded) {
			try { await deleteCatalogImage(env.DB, asset.id); } catch {}
		}
		console.error('[admin/products] create failed', error);
		return Response.json({ ok: false, error: 'Product creation failed. No product was published.' }, { status: 500 });
	}
};
