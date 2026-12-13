// Download each product's description-HTML images locally and rewrite the
// descriptionHtml to point at /desc/<slug>-<i>.<ext>. Fixes hotlinked/broken
// description images so everything is served from our own domain.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'src/data/products.json');
const OUT_DIR = path.join(ROOT, 'public/desc');

const UA =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1';

function extFromType(ct, url) {
	if (ct.includes('png')) return 'png';
	if (ct.includes('webp')) return 'webp';
	if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg';
	if (ct.includes('svg')) return 'svg';
	const m = url.split('?')[0].match(/\.(png|webp|jpe?g|svg)$/i);
	return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
}

// Shopify CDN supports on-the-fly resize; cap width to keep files lean.
function normalize(url) {
	if (url.includes('cdn.shopify.com')) {
		const u = new URL(url);
		u.searchParams.set('width', '1000');
		return u.toString();
	}
	return url;
}

const products = JSON.parse(await readFile(DATA, 'utf8'));
await mkdir(OUT_DIR, { recursive: true });

let total = 0;
let failed = 0;

for (const p of products) {
	if (!p.descriptionHtml) continue;
	const srcs = [...p.descriptionHtml.matchAll(/<img[^>]*\ssrc="([^"]+)"/gi)].map((m) => m[1]);
	let idx = 0;
	let html = p.descriptionHtml;
	for (const original of srcs) {
		const fetchUrl = normalize(original);
		try {
			const res = await fetch(fetchUrl, { headers: { 'User-Agent': UA, Referer: 'https://jalvedstore.in/' } });
			if (!res.ok) throw new Error('HTTP ' + res.status);
			const ct = res.headers.get('content-type') || '';
			const buf = Buffer.from(await res.arrayBuffer());
			const ext = extFromType(ct, fetchUrl);
			const name = `${p.slug}-${idx}.${ext}`;
			await writeFile(path.join(OUT_DIR, name), buf);
			// Replace this exact src occurrence with the local path.
			html = html.replace(original, `/desc/${name}`);
			total++;
			idx++;
		} catch (err) {
			failed++;
			console.warn(`  ! ${p.slug} img ${idx}: ${err.message} (${fetchUrl.slice(0, 70)})`);
			idx++;
		}
	}
	p.descriptionHtml = html;
	console.log(`${p.slug.padEnd(40)} ${idx} imgs`);
}

await writeFile(DATA, JSON.stringify(products, null, '\t') + '\n');
console.log(`\nDone. Downloaded ${total}, failed ${failed}. Rewrote ${DATA}`);
