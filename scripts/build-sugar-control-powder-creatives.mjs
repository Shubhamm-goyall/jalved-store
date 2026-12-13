import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const source = path.join(root, 'public/products/sugar-control-powder-0.jpg');
const workDir = path.join(root, 'creative/sugar-control-powder-v2');
const backgrounds = path.join(workDir, 'backgrounds');
const cutoutPath = path.join(workDir, 'product-cutout.png');
const previewDir = path.join(workDir, 'previews');

await mkdir(previewDir, { recursive: true });

function escapeXml(value) {
	return String(value)
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

function svg(width, height, content) {
	return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${content}</svg>`);
}

function multiline({ x, y, lines, size, color, weight = 700, anchor = 'start', gap = 1.08, tracking = 0 }) {
	const spans = lines.map((line, index) => `<tspan x="${x}" dy="${index === 0 ? 0 : Math.round(size * gap)}">${escapeXml(line)}</tspan>`).join('');
	return `<text x="${x}" y="${y}" text-anchor="${anchor}" fill="${color}" font-family="Arial, Helvetica, sans-serif" font-size="${size}" font-weight="${weight}" letter-spacing="${tracking}">${spans}</text>`;
}

async function extractExactForeground() {
	const mask = svg(966, 1280, `
		<defs><filter id="soft"><feGaussianBlur stdDeviation="0.7"/></filter></defs>
		<path filter="url(#soft)" fill="#ffffff" d="
			M396 44
			C338 45 304 48 296 56
			C287 65 284 76 284 92
			L282 165
			C282 182 289 190 304 196
			L304 203
			C311 209 314 215 314 224
			L314 238
			C279 248 252 267 230 296
			C208 325 198 355 197 394
			L196 1028
			C196 1081 211 1119 247 1149
			C278 1174 320 1184 371 1184
			L632 1184
			C688 1184 733 1172 764 1148
			C793 1123 806 1083 806 1032
			L805 394
			C804 355 794 325 773 297
			C751 268 724 249 689 238
			L689 224
			C689 214 692 207 700 202
			L700 196
			C714 190 721 182 721 165
			L720 92
			C720 76 717 65 708 56
			C700 48 665 45 607 44
			Z
		"/>
	`);
	await sharp(source)
		.ensureAlpha()
		.composite([{ input: mask, blend: 'dest-in' }])
		.png()
		.trim({ background: { r: 0, g: 0, b: 0, alpha: 0 } })
		.toFile(cutoutPath);
}

async function resizedBackground(file, width, height) {
	return sharp(path.join(backgrounds, file)).resize(width, height, { fit: 'cover' }).toBuffer();
}

async function resizedCutout(width) {
	return sharp(cutoutPath).resize({ width, withoutEnlargement: true }).png().toBuffer();
}

async function renderGalleryStudio() {
	const width = 1200;
	const height = 1200;
	const background = await resizedBackground('studio.png', width, height);
	const product = await resizedCutout(760);
	const productMeta = await sharp(product).metadata();
	const left = Math.round((width - productMeta.width) / 2);
	const top = Math.max(70, 1025 - productMeta.height);
	const shadow = svg(width, height, `<ellipse cx="600" cy="1052" rx="285" ry="34" fill="#263019" opacity="0.18" filter="blur(16px)"/>`);
	await sharp(background)
		.composite([{ input: shadow, top: 0, left: 0 }, { input: product, top, left }])
		.webp({ quality: 91, effort: 5 })
		.toFile(path.join(previewDir, 'gallery-studio-v2.webp'));
}

async function renderGalleryFeatures() {
	const width = 1200;
	const height = 1200;
	const background = await resizedBackground('botanical.png', width, height);
	const product = await resizedCutout(650);
	const productMeta = await sharp(product).metadata();
	const overlay = svg(width, height, `
		<defs><filter id="shadow"><feGaussianBlur stdDeviation="12"/></filter></defs>
		<rect x="62" y="68" width="1076" height="1064" rx="42" fill="#fffdf7" opacity="0.70"/>
		<ellipse cx="600" cy="872" rx="235" ry="25" fill="#1d281b" opacity="0.18" filter="url(#shadow)"/>
		<rect x="100" y="900" width="1000" height="180" rx="32" fill="#173b2a"/>
		<path d="M433 930v120M767 930v120" stroke="#ffffff" stroke-opacity="0.22" stroke-width="2"/>
		${multiline({ x: 267, y: 970, lines: ['AYURVEDIC', 'FORMULA'], size: 31, color: '#ffffff', anchor: 'middle', gap: 1.15, tracking: 1 })}
		${multiline({ x: 600, y: 970, lines: ['NATURAL', 'INGREDIENTS'], size: 31, color: '#ffffff', anchor: 'middle', gap: 1.15, tracking: 1 })}
		${multiline({ x: 933, y: 970, lines: ['SIMPLE DAILY', 'ROUTINE'], size: 31, color: '#ffffff', anchor: 'middle', gap: 1.15, tracking: 1 })}
	`);
	await sharp(background)
		.composite([
			{ input: overlay, top: 0, left: 0 },
			{ input: product, top: 92, left: Math.round((width - productMeta.width) / 2) },
		])
		.webp({ quality: 91, effort: 5 })
		.toFile(path.join(previewDir, 'gallery-features-v2.webp'));
}

async function renderGalleryOffer() {
	const width = 1200;
	const height = 1200;
	const background = await resizedBackground('editorial-dark.png', width, height);
	const product = await resizedCutout(610);
	const productMeta = await sharp(product).metadata();
	const overlay = svg(width, height, `
		<defs><filter id="shadow"><feGaussianBlur stdDeviation="13"/></filter></defs>
		<ellipse cx="330" cy="965" rx="220" ry="27" fill="#050a05" opacity="0.38" filter="url(#shadow)"/>
		<rect x="670" y="145" width="430" height="755" rx="42" fill="#fffaf0" opacity="0.96"/>
		<text x="885" y="245" text-anchor="middle" fill="#80651d" font-family="Arial, Helvetica, sans-serif" font-size="26" font-weight="700" letter-spacing="5">LIMITED TIME</text>
		${multiline({ x: 885, y: 390, lines: ['50%', 'OFF'], size: 104, color: '#be382e', anchor: 'middle', gap: 0.92, tracking: -2 })}
		<text x="885" y="590" text-anchor="middle" fill="#6f746c" font-family="Arial, Helvetica, sans-serif" font-size="40" font-weight="700">₹1,398</text>
		<line x1="790" y1="575" x2="980" y2="575" stroke="#6f746c" stroke-width="4"/>
		<text x="885" y="720" text-anchor="middle" fill="#102f22" font-family="Arial, Helvetica, sans-serif" font-size="94" font-weight="800">₹699</text>
		<rect x="742" y="768" width="286" height="68" rx="34" fill="#dfeadf"/>
		<text x="885" y="813" text-anchor="middle" fill="#1e5a3a" font-family="Arial, Helvetica, sans-serif" font-size="26" font-weight="700">PREPAID ₹599</text>
	`);
	await sharp(background)
		.composite([
			{ input: overlay, top: 0, left: 0 },
			{ input: product, top: Math.max(100, 1005 - productMeta.height), left: 28 },
		])
		.webp({ quality: 91, effort: 5 })
		.toFile(path.join(previewDir, 'gallery-offer-v2.webp'));
}

async function renderDescriptionLight() {
	const width = 1200;
	const height = 1500;
	const background = await resizedBackground('editorial-light.png', width, height);
	const product = await resizedCutout(590);
	const productMeta = await sharp(product).metadata();
	const overlay = svg(width, height, `
		<defs><filter id="shadow"><feGaussianBlur stdDeviation="12"/></filter></defs>
		<rect x="70" y="58" width="1060" height="184" rx="38" fill="#fffdf7" opacity="0.92"/>
		<text x="600" y="123" text-anchor="middle" fill="#8a6c22" font-family="Arial, Helvetica, sans-serif" font-size="24" font-weight="700" letter-spacing="6">AYURVEDIC WELLNESS</text>
		<text x="600" y="198" text-anchor="middle" fill="#173b2a" font-family="Arial, Helvetica, sans-serif" font-size="51" font-weight="800">A simple daily routine</text>
		<ellipse cx="600" cy="1028" rx="218" ry="24" fill="#25331f" opacity="0.18" filter="url(#shadow)"/>
		<rect x="70" y="1130" width="1060" height="298" rx="38" fill="#fffdf8" opacity="0.96"/>
		<circle cx="240" cy="1222" r="34" fill="#e5eee3"/><path d="M225 1224l11 11 23-27" fill="none" stroke="#276545" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
		<circle cx="600" cy="1222" r="34" fill="#e5eee3"/><path d="M585 1224l11 11 23-27" fill="none" stroke="#276545" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
		<circle cx="960" cy="1222" r="34" fill="#e5eee3"/><path d="M945 1224l11 11 23-27" fill="none" stroke="#276545" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
		${multiline({ x: 240, y: 1308, lines: ['AYURVEDIC', 'FORMULA'], size: 29, color: '#173b2a', anchor: 'middle', gap: 1.18, tracking: 1 })}
		${multiline({ x: 600, y: 1308, lines: ['NATURAL', 'INGREDIENTS'], size: 29, color: '#173b2a', anchor: 'middle', gap: 1.18, tracking: 1 })}
		${multiline({ x: 960, y: 1308, lines: ['EASY TO', 'INCLUDE'], size: 29, color: '#173b2a', anchor: 'middle', gap: 1.18, tracking: 1 })}
	`);
	await sharp(background)
		.composite([
			{ input: overlay, top: 0, left: 0 },
			{ input: product, top: Math.max(265, 1075 - productMeta.height), left: Math.round((width - productMeta.width) / 2) },
		])
		.webp({ quality: 91, effort: 5 })
		.toFile(path.join(previewDir, 'description-routine-v2.webp'));
}

async function renderDescriptionDark() {
	const width = 1200;
	const height = 1500;
	const background = await resizedBackground('editorial-dark.png', width, height);
	const product = await resizedCutout(565);
	const productMeta = await sharp(product).metadata();
	const overlay = svg(width, height, `
		<defs><filter id="shadow"><feGaussianBlur stdDeviation="14"/></filter></defs>
		<text x="92" y="118" fill="#d1b35c" font-family="Arial, Helvetica, sans-serif" font-size="23" font-weight="700" letter-spacing="6">THOUGHTFULLY PRESENTED</text>
		${multiline({ x: 92, y: 202, lines: ['Natural.', 'Simple.', 'Grounded.'], size: 74, color: '#ffffff', gap: 1.02, tracking: -1 })}
		<rect x="686" y="506" width="442" height="596" rx="38" fill="#f8f4e9" opacity="0.96"/>
		<ellipse cx="325" cy="1194" rx="210" ry="25" fill="#020502" opacity="0.42" filter="url(#shadow)"/>
		<text x="735" y="582" fill="#8a6c22" font-family="Arial, Helvetica, sans-serif" font-size="22" font-weight="700" letter-spacing="4">PRODUCT HIGHLIGHTS</text>
		<circle cx="735" cy="682" r="8" fill="#b89943"/><text x="770" y="692" fill="#173b2a" font-family="Arial, Helvetica, sans-serif" font-size="33" font-weight="700">Herbal formula</text>
		<circle cx="735" cy="798" r="8" fill="#b89943"/><text x="770" y="808" fill="#173b2a" font-family="Arial, Helvetica, sans-serif" font-size="33" font-weight="700">Natural ingredients</text>
		<circle cx="735" cy="914" r="8" fill="#b89943"/><text x="770" y="924" fill="#173b2a" font-family="Arial, Helvetica, sans-serif" font-size="33" font-weight="700">Easy daily routine</text>
		<circle cx="735" cy="1030" r="8" fill="#b89943"/><text x="770" y="1040" fill="#173b2a" font-family="Arial, Helvetica, sans-serif" font-size="33" font-weight="700">Securely sealed</text>
		<text x="600" y="1412" text-anchor="middle" fill="#efe6ce" font-family="Arial, Helvetica, sans-serif" font-size="27" font-weight="600">Follow the product label or your healthcare professional's guidance.</text>
	`);
	await sharp(background)
		.composite([
			{ input: overlay, top: 0, left: 0 },
			{ input: product, top: Math.max(460, 1230 - productMeta.height), left: 38 },
		])
		.webp({ quality: 91, effort: 5 })
		.toFile(path.join(previewDir, 'description-highlights-v2.webp'));
}

await extractExactForeground();
await Promise.all([
	renderGalleryStudio(),
	renderGalleryFeatures(),
	renderGalleryOffer(),
	renderDescriptionLight(),
	renderDescriptionDark(),
]);

await writeFile(path.join(workDir, 'manifest.json'), `${JSON.stringify({
	version: 2,
	source: 'public/products/sugar-control-powder-0.jpg',
	method: 'Original product pixels extracted deterministically; generated backgrounds only; exact copy added through SVG overlays.',
	outputs: [
		'previews/gallery-studio-v2.webp',
		'previews/gallery-features-v2.webp',
		'previews/gallery-offer-v2.webp',
		'previews/description-routine-v2.webp',
		'previews/description-highlights-v2.webp',
	],
}, null, 2)}\n`);

console.log('Built Sugar Control Powder creative set v2.');
