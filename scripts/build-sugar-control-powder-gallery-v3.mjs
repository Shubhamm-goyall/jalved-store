import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const source = path.join(root, 'public/products/sugar-control-powder-0.jpg');
const previousWorkDir = path.join(root, 'creative/sugar-control-powder-v2');
const workDir = path.join(root, 'creative/sugar-control-powder-v3');
const backgrounds = path.join(workDir, 'backgrounds');
const cutoutPath = path.join(workDir, 'product-cutout.png');
const previewDir = path.join(workDir, 'previews');
const productDir = path.join(root, 'public/products');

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
	const spans = lines
		.map((line, index) => `<tspan x="${x}" dy="${index === 0 ? 0 : Math.round(size * gap)}">${escapeXml(line)}</tspan>`)
		.join('');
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

	const masked = await sharp(source)
		.ensureAlpha()
		.composite([{ input: mask, blend: 'dest-in' }])
		.png()
		.toBuffer();

	await sharp(masked)
		.extract({ left: 190, top: 38, width: 625, height: 1152 })
		.png()
		.toFile(cutoutPath);
}

async function background(file, width = 1200, height = 1200) {
	return sharp(file).resize(width, height, { fit: 'cover' }).toBuffer();
}

async function generatedBackground(file) {
	return background(path.join(backgrounds, file));
}

async function previousBackground(file) {
	return background(path.join(previousWorkDir, 'backgrounds', file));
}

async function product(width) {
	const input = await sharp(cutoutPath).resize({ width, withoutEnlargement: true }).png().toBuffer();
	return { input, metadata: await sharp(input).metadata() };
}

async function save(name, image) {
	const preview = path.join(previewDir, name);
	const published = path.join(productDir, name);
	await image.webp({ quality: 91, effort: 5 }).toFile(preview);
	await copyFile(preview, published);
}

async function renderStudio() {
	const width = 1200;
	const height = 1200;
	const bg = await previousBackground('studio.png');
	const bottle = await product(620);
	const left = Math.round((width - bottle.metadata.width) / 2);
	const top = 26;
	const shadow = svg(width, height, `
		<defs><filter id="blur"><feGaussianBlur stdDeviation="17"/></filter></defs>
		<ellipse cx="600" cy="1082" rx="292" ry="31" fill="#263019" opacity="0.19" filter="url(#blur)"/>
	`);
	await save('sugar-control-powder-studio-v3.webp', sharp(bg).composite([
		{ input: shadow, top: 0, left: 0 },
		{ input: bottle.input, top, left },
	]));
}

async function renderRoutine() {
	const width = 1200;
	const height = 1200;
	const bg = await generatedBackground('routine.png');
	const bottle = await product(575);
	const left = Math.round((width - bottle.metadata.width) / 2) - 15;
	const top = 80;
	const treatment = svg(width, height, `
		<defs><filter id="blur"><feGaussianBlur stdDeviation="14"/></filter></defs>
		<ellipse cx="585" cy="1082" rx="265" ry="27" fill="#263019" opacity="0.16" filter="url(#blur)"/>
		<rect x="76" y="74" width="324" height="54" rx="27" fill="#fffdf7" opacity="0.91"/>
		<text x="238" y="110" text-anchor="middle" fill="#416442" font-family="Arial, Helvetica, sans-serif" font-size="21" font-weight="700" letter-spacing="2.5">DAILY WELLNESS</text>
	`);
	await save('sugar-control-powder-routine-v3.webp', sharp(bg).composite([
		{ input: treatment, top: 0, left: 0 },
		{ input: bottle.input, top, left },
	]));
}

async function renderIngredients() {
	const width = 1200;
	const height = 1200;
	const bg = await generatedBackground('ingredients.png');
	const bottle = await product(560);
	const left = Math.round((width - bottle.metadata.width) / 2);
	const top = 94;
	const treatment = svg(width, height, `
		<defs><filter id="blur"><feGaussianBlur stdDeviation="12"/></filter></defs>
		<ellipse cx="600" cy="1087" rx="252" ry="25" fill="#332d20" opacity="0.15" filter="url(#blur)"/>
		<text x="600" y="62" text-anchor="middle" fill="#7b6425" font-family="Arial, Helvetica, sans-serif" font-size="21" font-weight="700" letter-spacing="4.5">AYURVEDIC HERBAL FORMULA</text>
	`);
	await save('sugar-control-powder-ingredients-v3.webp', sharp(bg).composite([
		{ input: treatment, top: 0, left: 0 },
		{ input: bottle.input, top, left },
	]));
}

async function renderFeatures() {
	const width = 1200;
	const height = 1200;
	const bg = await previousBackground('botanical.png');
	const bottle = await product(520);
	const left = Math.round((width - bottle.metadata.width) / 2);
	const top = 32;
	const treatment = svg(width, height, `
		<defs><filter id="blur"><feGaussianBlur stdDeviation="12"/></filter></defs>
		<rect x="52" y="52" width="1096" height="1096" rx="46" fill="#fffdf7" opacity="0.74"/>
		<ellipse cx="600" cy="963" rx="245" ry="25" fill="#1d281b" opacity="0.16" filter="url(#blur)"/>
		<rect x="86" y="982" width="1028" height="142" rx="30" fill="#173b2a"/>
		<path d="M429 1004v98M771 1004v98" stroke="#ffffff" stroke-opacity="0.22" stroke-width="2"/>
		${multiline({ x: 258, y: 1034, lines: ['AYURVEDIC', 'FORMULA'], size: 26, color: '#ffffff', anchor: 'middle', gap: 1.12, tracking: 0.8 })}
		${multiline({ x: 600, y: 1034, lines: ['NATURAL', 'INGREDIENTS'], size: 26, color: '#ffffff', anchor: 'middle', gap: 1.12, tracking: 0.8 })}
		${multiline({ x: 942, y: 1034, lines: ['SIMPLE DAILY', 'ROUTINE'], size: 26, color: '#ffffff', anchor: 'middle', gap: 1.12, tracking: 0.8 })}
	`);
	await save('sugar-control-powder-features-v3.webp', sharp(bg).composite([
		{ input: treatment, top: 0, left: 0 },
		{ input: bottle.input, top, left },
	]));
}

async function renderOffer() {
	const width = 1200;
	const height = 1200;
	const bg = await previousBackground('editorial-dark.png');
	const bottle = await product(470);
	const left = 10;
	const top = 262;
	const treatment = svg(width, height, `
		<defs><filter id="blur"><feGaussianBlur stdDeviation="14"/></filter></defs>
		<ellipse cx="330" cy="1110" rx="230" ry="27" fill="#050a05" opacity="0.38" filter="url(#blur)"/>
		<rect x="662" y="112" width="456" height="880" rx="44" fill="#fffaf0" opacity="0.97"/>
		<text x="890" y="210" text-anchor="middle" fill="#80651d" font-family="Arial, Helvetica, sans-serif" font-size="25" font-weight="700" letter-spacing="4.5">LIMITED TIME</text>
		${multiline({ x: 890, y: 356, lines: ['50%', 'OFF'], size: 105, color: '#bd382e', anchor: 'middle', gap: 0.90, tracking: -2 })}
		<text x="890" y="585" text-anchor="middle" fill="#73766f" font-family="Arial, Helvetica, sans-serif" font-size="39" font-weight="700">₹1,398</text>
		<line x1="793" y1="570" x2="987" y2="570" stroke="#73766f" stroke-width="4"/>
		<text x="890" y="720" text-anchor="middle" fill="#102f22" font-family="Arial, Helvetica, sans-serif" font-size="93" font-weight="800">₹699</text>
		<rect x="742" y="780" width="296" height="72" rx="36" fill="#dfeadf"/>
		<text x="890" y="827" text-anchor="middle" fill="#1e5a3a" font-family="Arial, Helvetica, sans-serif" font-size="26" font-weight="700">PREPAID ₹599</text>
		<text x="890" y="915" text-anchor="middle" fill="#59645b" font-family="Arial, Helvetica, sans-serif" font-size="23" font-weight="600">FREE SHIPPING ACROSS INDIA</text>
	`);
	await save('sugar-control-powder-offer-v3.webp', sharp(bg).composite([
		{ input: treatment, top: 0, left: 0 },
		{ input: bottle.input, top, left },
	]));
}

await extractExactForeground();
await Promise.all([
	renderStudio(),
	renderRoutine(),
	renderIngredients(),
	renderFeatures(),
	renderOffer(),
]);

const outputs = [
	'sugar-control-powder-studio-v3.webp',
	'sugar-control-powder-routine-v3.webp',
	'sugar-control-powder-ingredients-v3.webp',
	'sugar-control-powder-features-v3.webp',
	'sugar-control-powder-offer-v3.webp',
];

await writeFile(path.join(workDir, 'manifest.json'), `${JSON.stringify({
	version: 3,
	source: 'public/products/sugar-control-powder-0.jpg',
	method: 'Exact source bottle pixels extracted deterministically; AI generation used only for two background plates; exact copy and prices added with SVG overlays.',
	descriptionAssetsChanged: false,
	backgroundProvenance: {
		studio: 'creative/sugar-control-powder-v2/backgrounds/studio.png',
		botanical: 'creative/sugar-control-powder-v2/backgrounds/botanical.png',
		dark: 'creative/sugar-control-powder-v2/backgrounds/editorial-dark.png',
		routine: 'creative/sugar-control-powder-v3/backgrounds/routine.png',
		ingredients: 'creative/sugar-control-powder-v3/backgrounds/ingredients.png',
	},
	outputs: outputs.map((file) => `public/products/${file}`),
}, null, 2)}\n`);

console.log('Built five-image Sugar Control Powder gallery v3.');
