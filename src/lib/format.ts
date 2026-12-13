export type Variant = {
	id: number;
	title: string;
	price: number;
	mrp: number | null;
	available: boolean;
	grams: number;
	sku: string;
	prepaidDiscount?: number;
};

export type Product = {
	slug: string;
	title: string;
	descriptionHtml: string;
	vendor: string;
	tags: string[];
	images: string[];
	variants: Variant[];
	published_at: string;
	pageConfig?: import('./catalog-page').CatalogPageConfig;
};

/** Compact Indian Rupee display used everywhere in the customer storefront. */
export function formatPrice(amount: number): string {
	const negative = amount < 0;
	const absolute = Math.abs(amount);
	const fixed = Number.isInteger(absolute) ? String(absolute) : absolute.toFixed(2).replace(/\.00$/, '');
	const [whole, decimal] = fixed.split('.');
	const grouped = whole.length <= 3
		? whole
		: `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${whole.slice(-3)}`;
	return `₹${negative ? '-' : ''}${grouped}${decimal ? `.${decimal}` : ''}`;
}

/** round((1 - price/mrp)*100), or null if mrp is missing/invalid. */
export function computeDiscountPct(price: number, mrp: number | null | undefined): number | null {
	if (!mrp || mrp <= price) return null;
	return Math.round((1 - price / mrp) * 100);
}
