const IMAGE_CHUNK_BYTES = 256 * 1024;
const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;

const SUPPORTED_IMAGE_TYPES = new Set([
	'image/jpeg',
	'image/png',
	'image/webp',
	'image/avif',
	'image/gif',
	'image/heic',
	'image/heif',
	'image/bmp',
	'image/tiff',
	'image/svg+xml',
]);

const TYPE_BY_EXTENSION: Record<string, string> = {
	jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif',
	gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', tif: 'image/tiff',
	tiff: 'image/tiff', svg: 'image/svg+xml',
};

export type CatalogImagePurpose = 'gallery' | 'description';

export type StoredCatalogImage = {
	id: string;
	url: string;
	width: number | null;
	height: number | null;
	originalBytes: number;
	storedBytes: number;
	contentType: 'image/webp';
};

function imageType(file: File): string {
	const declared = file.type.toLowerCase().trim();
	if (SUPPORTED_IMAGE_TYPES.has(declared)) return declared;
	const extension = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
	return TYPE_BY_EXTENSION[extension] || '';
}

export function validateCatalogImage(file: File): void {
	if (!imageType(file)) throw new Error(`${file.name || 'This file'} is not a supported image.`);
	if (file.size < 1) throw new Error(`${file.name || 'This image'} is empty.`);
	if (file.size > MAX_SOURCE_IMAGE_BYTES) throw new Error(`${file.name || 'This image'} exceeds the 20 MB image limit.`);
}

export function newCatalogImageId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function catalogImageUrl(id: string): string {
	return `/api/catalog/image/${id}`;
}

export function catalogImageId(url: string): string | null {
	return url.match(/^\/api\/catalog\/image\/([a-f0-9]{32})$/i)?.[1] || null;
}

async function storeBytes(db: D1Database, id: string, bytes: Uint8Array, contentType: string): Promise<void> {
	const statements: D1PreparedStatement[] = [];
	for (let offset = 0, index = 0; offset < bytes.length; offset += IMAGE_CHUNK_BYTES, index += 1) {
		const chunk = bytes.slice(offset, Math.min(offset + IMAGE_CHUNK_BYTES, bytes.length));
		statements.push(db.prepare(
			`INSERT INTO catalog_image_chunks (image_id,chunk_index,content_type,data) VALUES (?,?,?,?)`
		).bind(id, index, contentType, chunk.buffer));
	}
	if (!statements.length) throw new Error('The optimized image was empty.');
	await db.batch(statements);
}

export async function deleteCatalogImage(db: D1Database, id: string): Promise<void> {
	await db.prepare(`DELETE FROM catalog_image_chunks WHERE image_id=?`).bind(id).run();
}

/**
 * Every owner upload is normalized once before it reaches D1. Customer
 * requests therefore never download an original multi-megabyte phone photo.
 * Gallery sources retain enough resolution for retina product imagery, while
 * description artwork is capped to the storefront's actual rendered width.
 */
export async function optimizeAndStoreCatalogImage(
	db: D1Database,
	images: ImagesBinding,
	file: File,
	purpose: CatalogImagePurpose,
): Promise<StoredCatalogImage> {
	validateCatalogImage(file);
	const info = await images.info(file.stream());
	const sourceWidth = 'width' in info ? info.width : null;
	const sourceHeight = 'height' in info ? info.height : null;
	const maxWidth = purpose === 'gallery' ? 1440 : 1080;
	const transformed = await images.input(file.stream())
		.transform({ width: maxWidth, fit: 'scale-down' })
		.output({ format: 'image/webp', quality: purpose === 'gallery' ? 78 : 76, anim: false });
	const response = transformed.response();
	if (!response.ok) throw new Error(`Image optimization failed (HTTP ${response.status}).`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (!bytes.byteLength) throw new Error('Image optimization produced an empty file.');
	const scale = sourceWidth && sourceWidth > maxWidth ? maxWidth / sourceWidth : 1;
	const width = sourceWidth ? Math.max(1, Math.round(sourceWidth * scale)) : null;
	const height = sourceHeight ? Math.max(1, Math.round(sourceHeight * scale)) : null;
	const id = newCatalogImageId();
	await storeBytes(db, id, bytes, 'image/webp');
	return {
		id,
		url: catalogImageUrl(id),
		width,
		height,
		originalBytes: file.size,
		storedBytes: bytes.byteLength,
		contentType: 'image/webp',
	};
}

/** Remove a few abandoned editor uploads without scanning or writing heavily. */
export async function cleanupAbandonedCatalogImages(db: D1Database, limit = 12): Promise<number> {
	let candidates: Array<{ image_id: string }> = [];
	try {
		const result = await db.prepare(
			`SELECT image_id FROM catalog_image_chunks
			 WHERE created_at < datetime('now','-24 hours')
			 GROUP BY image_id ORDER BY MIN(created_at) ASC LIMIT ?`
		).bind(Math.max(1, Math.min(30, limit))).all<{ image_id: string }>();
		candidates = result.results || [];
	} catch { return 0; }
	let removed = 0;
	for (const { image_id: id } of candidates) {
		const needle = `%/api/catalog/image/${id}%`;
		try {
			const used = await db.prepare(
				`SELECT 1 used FROM catalog_products WHERE images_json LIKE ? OR description_html LIKE ?
				 UNION ALL SELECT 1 FROM catalog_product_drafts WHERE draft_json LIKE ?
				 UNION ALL SELECT 1 FROM catalog_product_revisions WHERE snapshot_json LIKE ? LIMIT 1`
			).bind(needle, needle, needle, needle).first();
			if (!used) { await deleteCatalogImage(db, id); removed += 1; }
		} catch { /* A missing editor table must never break an upload. */ }
	}
	return removed;
}
