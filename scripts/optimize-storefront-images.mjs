import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const products = JSON.parse(await readFile(path.join(root, 'src/data/products.json'), 'utf8'));
const sources = new Set();

for (const product of products) {
	for (const image of product.images || []) sources.add(image);
	for (const match of String(product.descriptionHtml || '').matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
		sources.add(match[1]);
	}
}

const supported = /^\/(products|desc)\/(.+)\.(jpe?g|png|webp)$/i;
let written = 0;
let skipped = 0;

for (const sourceUrl of [...sources].sort()) {
	const match = sourceUrl.match(supported);
	if (!match) continue;
	const [, folder, basename, extension] = match;
	const sourcePath = path.join(root, 'public', folder, `${basename}.${extension}`);
	const sourceStat = await stat(sourcePath);
	const widths = folder === 'products' ? [160, 480, 720, 900] : [480, 720, 900];
	const quality = folder === 'products' ? 80 : 82;

	for (const width of widths) {
		const outputPath = path.join(root, 'public', 'optimized', folder, `${basename}-${width}.webp`);
		try {
			const outputStat = await stat(outputPath);
			if (outputStat.mtimeMs >= sourceStat.mtimeMs) {
				skipped++;
				continue;
			}
		} catch {}

		await mkdir(path.dirname(outputPath), { recursive: true });
		await sharp(sourcePath)
			.rotate()
			.resize({ width, withoutEnlargement: true })
			.webp({ quality, effort: 4, smartSubsample: true })
			.toFile(outputPath);
		written++;
	}
}

console.log(`Optimized storefront images: ${written} written, ${skipped} current.`);
