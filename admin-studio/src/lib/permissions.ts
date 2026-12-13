export type StudioRole = 'owner' | 'analyst' | 'support' | 'viewer';
export type StudioResource = 'overview' | 'orders' | 'fulfillment' | 'customers' | 'recovery' | 'outage' | 'products' | 'analytics' | 'checkout' | 'acquisition' | 'system' | 'operations' | 'session' | 'health' | 'unknown';

const ACCESS: Record<StudioRole, ReadonlySet<StudioResource>> = {
	owner: new Set(['overview', 'orders', 'fulfillment', 'customers', 'recovery', 'outage', 'products', 'analytics', 'checkout', 'acquisition', 'system', 'operations', 'session', 'health']),
	analyst: new Set(['products', 'analytics', 'checkout', 'acquisition', 'session', 'health']),
	support: new Set(['overview', 'orders', 'fulfillment', 'customers', 'recovery', 'outage', 'products', 'session', 'health']),
	viewer: new Set(['products', 'analytics', 'checkout', 'acquisition', 'session', 'health']),
};

export function resourceForPath(pathname: string): StudioResource {
	if (pathname === '/' || pathname === '') return 'overview';
	if (pathname.startsWith('/orders')) return 'orders';
	if (pathname.startsWith('/fulfillment')) return 'fulfillment';
	if (pathname.startsWith('/customers')) return 'customers';
	if (pathname.startsWith('/recovery') || pathname.startsWith('/api/recovery')) return 'recovery';
	if (pathname.startsWith('/outage')) return 'outage';
	if (pathname.startsWith('/products') || pathname.startsWith('/api/product-timezone')) return 'products';
	if (pathname.startsWith('/analytics')) return 'analytics';
	if (pathname.startsWith('/checkout')) return 'checkout';
	if (pathname.startsWith('/acquisition')) return 'acquisition';
	if (pathname.startsWith('/system')) return 'system';
	if (pathname.startsWith('/operations') || pathname.startsWith('/api/actions')) return 'operations';
	if (pathname.startsWith('/api/notes')) return 'orders';
	if (pathname.startsWith('/api/session') || pathname.startsWith('/api/logout') || pathname.startsWith('/login')) return 'session';
	if (pathname.startsWith('/health')) return 'health';
	return 'unknown';
}

export function canAccess(role: StudioRole, resource: StudioResource): boolean {
	return resource === 'unknown' || ACCESS[role].has(resource);
}

export function canAccessPath(role: StudioRole, pathname: string): boolean {
	return canAccess(role, resourceForPath(pathname));
}

export function defaultPathForRole(role: StudioRole): string {
	return role === 'analyst' || role === 'viewer' ? '/analytics' : '/';
}
