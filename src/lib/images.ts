const OPTIMIZABLE_IMAGE = /^\/(products|desc)\/(.+)\.(?:jpe?g|png|webp)$/i;
const HOSTED_IMAGE = /^\/api\/catalog\/image\/[a-z0-9_-]{20,100}$/i;

export function optimizedImageSrc(src: string, width: 160 | 480 | 720 | 900): string {
	if (HOSTED_IMAGE.test(src)) return `${src}?width=${width}`;
	const match = src.match(OPTIMIZABLE_IMAGE);
	if (!match) return src;
	return `/optimized/${match[1].toLowerCase()}/${match[2]}-${width}.webp`;
}

// 720w exists because `sizes` on a phone resolves to roughly 310 CSS px; at
// DPR 2 that needs ~620 device px, and without this tier the smallest
// candidate large enough was 900w — a third more bytes than the screen can
// show. Devices that genuinely need 900w still pick it.
export function optimizedImageSrcset(src: string, widths: Array<480 | 720 | 900> = [480, 720, 900]): string | undefined {
	if (!OPTIMIZABLE_IMAGE.test(src) && !HOSTED_IMAGE.test(src)) return undefined;
	return widths.map((width) => `${optimizedImageSrc(src, width)} ${width}w`).join(', ');
}

/**
 * Product descriptions are trusted local catalog HTML. Rewrite only their
 * image tags so artwork uses responsive WebP files. Description artwork sits
 * below the fold, so it loads lazily at low priority: eager description
 * images were competing with the hero (LCP) image for bandwidth on slow
 * mobile connections. Native lazy-loading prefetches well ahead of the
 * viewport (~1500px+ lookahead on 4G), so the artwork is still ready before
 * the customer scrolls to it.
 */
export function optimizeDescriptionImages(html: string): string {
	return html.replace(/<img\b([^>]*)>/gi, (tag, attributes: string) => {
		const sourceMatch = attributes.match(/\bsrc\s*=\s*(["'])(.*?)\1/i);
		if (!sourceMatch || (!OPTIMIZABLE_IMAGE.test(sourceMatch[2]) && !HOSTED_IMAGE.test(sourceMatch[2]))) return tag;

		const source = sourceMatch[2];
		const cleaned = attributes
			.replace(/\s(?:loading|decoding|fetchpriority|srcset|sizes)\s*=\s*(["']).*?\1/gi, '')
			.replace(sourceMatch[0], `src="${optimizedImageSrc(source, 900)}"`);

		return `<img${cleaned} srcset="${optimizedImageSrcset(source)}" sizes="(max-width: 512px) calc(100vw - 32px), 480px" loading="lazy" decoding="async" fetchpriority="low">`;
	});
}
