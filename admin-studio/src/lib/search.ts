export function searchTokens(query: string): string[] {
	return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

export function matchesWordQuery(haystack: string, query: string): boolean {
	const normalized = haystack.toLowerCase();
	return searchTokens(query).every((token) => normalized.includes(token));
}
