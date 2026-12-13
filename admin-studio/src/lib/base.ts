const configured = ((import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL || '/adminstudio').replace(/\/+$/, '');

export const STUDIO_BASE = configured === '/' ? '' : configured;

export function studioPath(path = '/'): string {
	if (/^(?:https?:|mailto:|tel:|#)/.test(path)) return path;
	const normalized = path.startsWith('/') ? path : `/${path}`;
	return `${STUDIO_BASE}${normalized}`;
}

export function studioRelativePath(pathname: string): string {
	if (STUDIO_BASE && (pathname === STUDIO_BASE || pathname.startsWith(`${STUDIO_BASE}/`))) {
		return pathname.slice(STUDIO_BASE.length) || '/';
	}
	return pathname || '/';
}
