import sharp from 'sharp';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const descDir = path.join(root, 'public', 'desc');
const background = path.join(descDir, 'vijaysar-description-background.png');
const prefix = 'sugar-balance-vijaysar-wood-glass';

function roundedRect(width, height, radius, fill) {
	return Buffer.from(
		`<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
			<rect width="${width}" height="${height}" rx="${radius}" fill="${fill}" />
		</svg>`
	);
}

for (let index = 0; index < 6; index++) {
	const input = path.join(descDir, `${prefix}-${index}.jpg`);
	const output = path.join(descDir, `${prefix}-${index}-v2.jpg`);
	const metadata = await sharp(input).metadata();
	const width = metadata.width;
	const height = metadata.height;
	if (!width || !height) throw new Error(`Missing dimensions for ${input}`);

	const contentWidth = Math.round(width * 0.88);
	const contentHeight = Math.round(height * 0.88);
	const mattePadding = Math.max(8, Math.round(Math.min(width, height) * 0.014));
	const matteWidth = contentWidth + mattePadding * 2;
	const matteHeight = contentHeight + mattePadding * 2;
	const left = Math.round((width - matteWidth) / 2);
	const top = Math.round((height - matteHeight) / 2);
	const radius = Math.max(14, Math.round(Math.min(width, height) * 0.026));

	const panel = await sharp(input)
		.resize(contentWidth, contentHeight, { fit: 'fill' })
		.modulate({ brightness: 1.025, saturation: 0.9 })
		.sharpen({ sigma: 0.45 })
		.composite([{ input: roundedRect(contentWidth, contentHeight, radius - 4, '#fff'), blend: 'dest-in' }])
		.png()
		.toBuffer();

	const matte = await sharp({
		create: { width: matteWidth, height: matteHeight, channels: 4, background: '#fffdf6' },
	})
		.composite([{ input: roundedRect(matteWidth, matteHeight, radius, '#fffdf6'), blend: 'dest-in' }])
		.png()
		.toBuffer();

	const shadow = await sharp({
		create: { width: matteWidth, height: matteHeight, channels: 4, background: { r: 35, g: 55, b: 28, alpha: 0.24 } },
	})
		.composite([{ input: roundedRect(matteWidth, matteHeight, radius, '#000'), blend: 'dest-in' }])
		.blur(Math.max(8, Math.round(Math.min(width, height) * 0.016)))
		.png()
		.toBuffer();

	await sharp(background)
		.resize(width, height, { fit: 'cover', position: 'centre' })
		.modulate({ brightness: 1.03, saturation: 0.76 })
		.composite([
			{ input: shadow, left: left + 3, top: top + 6 },
			{ input: matte, left, top },
			{ input: panel, left: left + mattePadding, top: top + mattePadding },
		])
		.flatten({ background: '#f7f3e6' })
		.jpeg({ quality: 90, chromaSubsampling: '4:4:4', progressive: true })
		.toFile(output);

	console.log(`${path.basename(output)} ${width}x${height}`);
}
