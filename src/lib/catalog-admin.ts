export type NewCatalogVariant = {
	id: number;
	title: string;
	price: number;
	mrp: number | null;
	available: boolean;
	grams: number;
	sku: string;
	prepaidDiscount?: number;
};

function values(form: FormData, key: string): string[] {
	return form.getAll(key).map((value) => String(value).trim());
}

export function catalogSlug(value: string): string {
	return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
}

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

const SAFE_DESCRIPTION_TAGS = new Set(['p', 'br', 'h1', 'h2', 'h3', 'h4', 'strong', 'b', 'em', 'ul', 'ol', 'li', 'blockquote', 'figure', 'figcaption', 'img', 'a', 'div', 'span']);

function safeUrl(value: string, image = false): string {
	const clean = value.trim();
	if (clean.startsWith('/') && !clean.startsWith('//')) return clean;
	if (/^https:\/\//i.test(clean)) return clean;
	if (!image && /^mailto:/i.test(clean)) return clean;
	return '';
}

/** Strip active markup while preserving useful product-description content. */
export function sanitizeCatalogHtml(value: string): string {
	const withoutActiveContent = value
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<(script|style|iframe|object|embed|form|input|button|textarea|select)[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
		.replace(/<(script|style|iframe|object|embed|form|input|button|textarea|select)[^>]*\/?>/gi, '');
	return withoutActiveContent.replace(/<\/?([a-z0-9-]+)([^>]*)>/gi, (token, rawTag: string, rawAttributes: string) => {
		const tag = rawTag.toLowerCase();
		if (!SAFE_DESCRIPTION_TAGS.has(tag)) return '';
		if (token.startsWith('</')) return ['br', 'img'].includes(tag) ? '' : `</${tag}>`;
		const attributes: string[] = [];
		const attributePattern = /([a-zA-Z][a-zA-Z0-9:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
		let match: RegExpExecArray | null;
		while ((match = attributePattern.exec(rawAttributes))) {
			const name = match[1].toLowerCase();
			const raw = match[2] ?? match[3] ?? match[4] ?? '';
			if (tag === 'img' && name === 'src') {
				const url = safeUrl(raw, true);
				if (url) attributes.push(`src="${escapeHtml(url)}"`);
			} else if (tag === 'img' && name === 'alt') attributes.push(`alt="${escapeHtml(raw.slice(0, 240))}"`);
			else if (tag === 'img' && (name === 'width' || name === 'height')) {
				const dimension = Math.max(1, Math.min(12_000, Math.round(Number(raw) || 0)));
				if (dimension) attributes.push(`${name}="${dimension}"`);
			}
			else if (tag === 'a' && name === 'href') {
				const url = safeUrl(raw);
				if (url) attributes.push(`href="${escapeHtml(url)}"`);
			}
		}
		if (tag === 'img') attributes.push('loading="lazy"', 'decoding="async"');
		if (tag === 'a') attributes.push('rel="noopener noreferrer"');
		return `<${tag}${attributes.length ? ` ${attributes.join(' ')}` : ''}>`;
	});
}

export function catalogDescriptionHtml(value: string): string {
	return value.split(/\n{2,}/).map((paragraph) => paragraph.trim()).filter(Boolean)
		.map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`).join('\n');
}

function parseNumber(value: string, label: string, min = 0): number {
	const number = Number(value);
	if (!Number.isFinite(number) || number < min) throw new Error(`${label} must be ${min > 0 ? 'greater than zero' : 'zero or more'}.`);
	return Math.round(number * 100) / 100;
}

export function parseCatalogVariants(form: FormData, seed = Date.now() * 100): NewCatalogVariant[] {
	const titles = values(form, 'variant_title');
	const prices = values(form, 'variant_price');
	const mrps = values(form, 'variant_mrp');
	const skus = values(form, 'variant_sku');
	const grams = values(form, 'variant_grams');
	const availability = values(form, 'variant_available');
	if (titles.length < 1 || titles.length > 12) throw new Error('Add between 1 and 12 variants.');
	if ([prices, mrps, skus, grams, availability].some((list) => list.length !== titles.length)) throw new Error('Variant fields are incomplete.');
	return titles.map((title, index) => {
		if (!title || title.length > 80) throw new Error(`Variant ${index + 1} needs a short title.`);
		const price = parseNumber(prices[index], `Variant ${index + 1} price`, 0.01);
		const mrp = mrps[index] ? parseNumber(mrps[index], `Variant ${index + 1} MRP`, 0.01) : null;
		if (mrp !== null && mrp < price) throw new Error(`Variant ${index + 1} MRP cannot be below its selling price.`);
		return {
			id: seed + index,
			title,
			price,
			mrp,
			available: availability[index] === '1',
			grams: grams[index] ? Math.round(parseNumber(grams[index], `Variant ${index + 1} weight`)) : 0,
			sku: skus[index].slice(0, 80),
		};
	});
}

export function parseEditedCatalogVariants(value: unknown): NewCatalogVariant[] {
	if (!Array.isArray(value) || value.length < 1 || value.length > 12) throw new Error('Add between 1 and 12 variants.');
	const seen = new Set<number>();
	return value.map((entry, index) => {
		const row = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
		const title = String(row.title || '').trim().slice(0, 80);
		if (!title) throw new Error(`Variant ${index + 1} needs a short title.`);
		const price = parseNumber(String(row.price ?? ''), `Variant ${index + 1} price`, 0.01);
		const mrp = row.mrp === null || row.mrp === undefined || row.mrp === '' ? null : parseNumber(String(row.mrp), `Variant ${index + 1} MRP`, 0.01);
		if (mrp !== null && mrp < price) throw new Error(`Variant ${index + 1} MRP cannot be below its selling price.`);
		let id = Number(row.id);
		if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) id = Date.now() * 100 + index;
		seen.add(id);
		const prepaidDiscount = Math.max(0, Math.min(price, Number(row.prepaidDiscount) || 0));
		return {
			id,
			title,
			price,
			mrp,
			available: row.available !== false,
			grams: Math.max(0, Math.round(Number(row.grams) || 0)),
			sku: String(row.sku || '').trim().slice(0, 80),
			...(prepaidDiscount > 0 ? { prepaidDiscount } : {}),
		};
	});
}
