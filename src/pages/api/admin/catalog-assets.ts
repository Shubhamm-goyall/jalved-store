import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import { bundledCatalog } from '../../../lib/catalog';
import {
	cleanupAbandonedCatalogImages,
	deleteCatalogImage,
	optimizeAndStoreCatalogImage,
	validateCatalogImage,
	type StoredCatalogImage,
} from '../../../lib/catalog-images';
import { catalogSlug } from '../../../lib/catalog-admin';
import { isAuthed } from '../../../lib/admin-auth';

export const prerender = false;

const MAX_FILES = 8;
const MAX_TOTAL_BYTES = 48 * 1024 * 1024;

function files(form: FormData): File[] {
	return form.getAll('images').filter((value): value is File => value instanceof File && value.size > 0);
}

async function productExists(slug: string): Promise<boolean> {
	if (bundledCatalog.some((product) => product.slug === slug)) return true;
	return !!(await env.DB.prepare(`SELECT 1 found FROM catalog_products WHERE slug=? LIMIT 1`).bind(slug).first());
}

export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
	let form: FormData;
	try { form = await request.formData(); }
	catch { return Response.json({ ok: false, error: 'Invalid image upload.' }, { status: 400 }); }
	const slug = catalogSlug(String(form.get('slug') || ''));
	if (!slug || !(await productExists(slug))) return Response.json({ ok: false, error: 'Product was not found.' }, { status: 404 });
	const uploadedFiles = files(form);
	if (!uploadedFiles.length || uploadedFiles.length > MAX_FILES) {
		return Response.json({ ok: false, error: `Upload between 1 and ${MAX_FILES} images at a time.` }, { status: 400 });
	}
	if (uploadedFiles.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES) {
		return Response.json({ ok: false, error: 'The selected images exceed the 48 MB total upload limit.' }, { status: 413 });
	}
	try { uploadedFiles.forEach(validateCatalogImage); }
	catch (error) { return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Unsupported image.' }, { status: 415 }); }

	const assets: StoredCatalogImage[] = [];
	try {
		for (const file of uploadedFiles) assets.push(await optimizeAndStoreCatalogImage(env.DB, env.IMAGES, file, 'description'));
		if (form.get('dry_run') === '1') {
			for (const asset of assets) await deleteCatalogImage(env.DB, asset.id);
			return Response.json({
				ok: true,
				dryRun: true,
				images: assets.length,
				originalBytes: assets.reduce((sum, asset) => sum + asset.originalBytes, 0),
				optimizedBytes: assets.reduce((sum, asset) => sum + asset.storedBytes, 0),
			});
		}
		try { waitUntil(cleanupAbandonedCatalogImages(env.DB).then(() => undefined)); } catch {}
		return Response.json({
			ok: true,
			assets: assets.map(({ url, width, height, originalBytes, storedBytes }) => ({ url, width, height, originalBytes, storedBytes })),
		});
	} catch (error) {
		for (const asset of assets) {
			try { await deleteCatalogImage(env.DB, asset.id); } catch {}
		}
		console.error('[admin/catalog-assets] upload failed', error);
		return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Image optimization failed.' }, { status: 500 });
	}
};
