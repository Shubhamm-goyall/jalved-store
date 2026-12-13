import type { Variant } from './format';

export type TrustBadgeKind = 'return' | 'shield' | 'truck' | 'support' | 'quality';
export type CatalogTrustBadge = { kind: TrustBadgeKind; label: string; detail: string };
export type CatalogDeliveryStep = { label: string; offsetDays: number };
export type CatalogFaq = { question: string; answer: string };
export type CatalogReview = { name: string; text: string; rating: number };

export type CatalogPageConfig = {
	version: 1;
	subtitle: string;
	promoBadge: string;
	variantLabel: string;
	codButtonLabel: string;
	prepaidButtonLabel: string;
	seoTitle: string;
	seoDescription: string;
	reviewsHeading: string;
	faqHeading: string;
	readyHeading: string;
	showDescription: boolean;
	showDeliveryTimeline: boolean;
	showTrustBadges: boolean;
	showReviews: boolean;
	showFaq: boolean;
	showReadyToOrder: boolean;
	showRelatedProducts: boolean;
	trustBadges: CatalogTrustBadge[];
	deliverySteps: CatalogDeliveryStep[];
	faqs: CatalogFaq[];
	reviews: CatalogReview[];
};

export type CatalogEditorProduct = {
	slug: string;
	title: string;
	vendor: string;
	tags: string[];
	descriptionHtml: string;
	variants: Variant[];
	pageConfig: CatalogPageConfig;
};

const DEFAULT_TRUST_BADGES: CatalogTrustBadge[] = [
	{ kind: 'return', label: 'Easy', detail: 'Returns' },
	{ kind: 'shield', label: 'Money-back', detail: 'Promise' },
	{ kind: 'truck', label: 'Free', detail: 'Delivery' },
	{ kind: 'support', label: '24/7', detail: 'Support' },
	{ kind: 'quality', label: 'Quality', detail: 'Checked' },
];

const DEFAULT_FAQS: CatalogFaq[] = [
	{ question: 'How long does delivery take?', answer: 'Orders are usually shipped within 24-48 hours and delivered within 4-6 business days, depending on your location.' },
	{ question: 'Is Cash on Delivery (COD) available?', answer: 'Yes, Cash on Delivery is available across India. Prepaid payment may also be available on this product.' },
	{ question: 'What is your return & refund policy?', answer: 'We offer easy returns and a money-back promise. See our Refund Policy page for complete eligibility and process details.' },
	{ question: 'How do I track my order?', answer: "Once your order ships, you'll receive tracking details via SMS or WhatsApp on the mobile number provided at checkout." },
];

function clean(value: unknown, max: number, fallback = ''): string {
	return typeof value === 'string' ? value.trim().slice(0, max) : fallback;
}

function boolean(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

function array<T>(value: unknown): T[] {
	return Array.isArray(value) ? value : [];
}

export function defaultCatalogPageConfig(title = ''): CatalogPageConfig {
	return {
		version: 1,
		subtitle: '',
		promoBadge: 'Limited Time Deal',
		variantLabel: 'Select Pack',
		codButtonLabel: 'Order Now - Cash on Delivery',
		prepaidButtonLabel: 'Pay Online · Save ₹{saving}',
		seoTitle: title ? `${title} | JalVed Store` : '',
		seoDescription: '',
		reviewsHeading: 'What Our Customers Say',
		faqHeading: 'Frequently Asked Questions',
		readyHeading: 'Ready to start?',
		showDescription: true,
		showDeliveryTimeline: true,
		showTrustBadges: true,
		showReviews: true,
		showFaq: true,
		showReadyToOrder: true,
		showRelatedProducts: true,
		trustBadges: DEFAULT_TRUST_BADGES.map((badge) => ({ ...badge })),
		deliverySteps: [
			{ label: 'Ordered', offsetDays: 0 },
			{ label: 'Shipped', offsetDays: 1 },
			{ label: 'Delivered', offsetDays: 4 },
		],
		faqs: DEFAULT_FAQS.map((faq) => ({ ...faq })),
		reviews: [],
	};
}

export function normalizeCatalogPageConfig(value: unknown, title = ''): CatalogPageConfig {
	const defaults = defaultCatalogPageConfig(title);
	const source = value && typeof value === 'object' ? value as Record<string, unknown> : {};
	const trustBadges = array<Record<string, unknown>>(source.trustBadges).slice(0, 5).map((badge, index) => {
		const fallback = defaults.trustBadges[index] || defaults.trustBadges[0];
		const kind = clean(badge?.kind, 20) as TrustBadgeKind;
		return {
			kind: (['return', 'shield', 'truck', 'support', 'quality'] as string[]).includes(kind) ? kind : fallback.kind,
			label: clean(badge?.label, 24, fallback.label),
			detail: clean(badge?.detail, 24, fallback.detail),
		};
	});
	const deliverySteps = array<Record<string, unknown>>(source.deliverySteps).slice(0, 3).map((step, index) => ({
		label: clean(step?.label, 24, defaults.deliverySteps[index]?.label || `Step ${index + 1}`),
		offsetDays: Math.max(0, Math.min(30, Math.round(Number(step?.offsetDays) || 0))),
	}));
	const faqs = array<Record<string, unknown>>(source.faqs).slice(0, 12).map((faq) => ({
		question: clean(faq?.question, 180),
		answer: clean(faq?.answer, 1200),
	})).filter((faq) => faq.question && faq.answer);
	const reviews = array<Record<string, unknown>>(source.reviews).slice(0, 20).map((review) => ({
		name: clean(review?.name, 80),
		text: clean(review?.text, 1200),
		rating: Math.max(1, Math.min(5, Math.round(Number(review?.rating) || 5))),
	})).filter((review) => review.name && review.text);

	return {
		version: 1,
		subtitle: clean(source.subtitle, 300),
		promoBadge: clean(source.promoBadge, 80, defaults.promoBadge),
		variantLabel: clean(source.variantLabel, 80, defaults.variantLabel),
		codButtonLabel: clean(source.codButtonLabel, 100, defaults.codButtonLabel),
		prepaidButtonLabel: clean(source.prepaidButtonLabel, 120, defaults.prepaidButtonLabel),
		seoTitle: clean(source.seoTitle, 160, defaults.seoTitle),
		seoDescription: clean(source.seoDescription, 320),
		reviewsHeading: clean(source.reviewsHeading, 100, defaults.reviewsHeading),
		faqHeading: clean(source.faqHeading, 100, defaults.faqHeading),
		readyHeading: clean(source.readyHeading, 100, defaults.readyHeading),
		showDescription: boolean(source.showDescription, defaults.showDescription),
		showDeliveryTimeline: boolean(source.showDeliveryTimeline, defaults.showDeliveryTimeline),
		showTrustBadges: boolean(source.showTrustBadges, defaults.showTrustBadges),
		showReviews: boolean(source.showReviews, defaults.showReviews),
		showFaq: boolean(source.showFaq, defaults.showFaq),
		showReadyToOrder: boolean(source.showReadyToOrder, defaults.showReadyToOrder),
		showRelatedProducts: boolean(source.showRelatedProducts, defaults.showRelatedProducts),
		trustBadges: trustBadges.length === 5 ? trustBadges : defaults.trustBadges,
		deliverySteps: deliverySteps.length === 3 ? deliverySteps : defaults.deliverySteps,
		faqs: faqs.length ? faqs : defaults.faqs,
		reviews,
	};
}

export function parseCatalogPageConfig(value: string | null | undefined, title = ''): CatalogPageConfig {
	if (!value) return defaultCatalogPageConfig(title);
	try { return normalizeCatalogPageConfig(JSON.parse(value), title); }
	catch { return defaultCatalogPageConfig(title); }
}

export function formatPrepaidButtonLabel(template: string, saving: number): string {
	return template.replaceAll('{saving}', String(Math.max(0, saving)));
}
