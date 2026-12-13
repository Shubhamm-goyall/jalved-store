import { defineMiddleware } from "astro:middleware";
import { env, waitUntil } from 'cloudflare:workers';
import { bypassStorefrontHtmlCache, storefrontHtmlCacheKey } from './lib/storefront-cache';
import { ownerResponse } from './lib/owner-auth';

// Catalogue edits invalidate their exact cache keys (see api/admin/products)
// and a deploy changes the release id, so a long freshness window is safe: it
// turns nearly every ad-click landing into an instant edge HIT instead of a
// full server render.
const CACHE_FRESH_MS = 4 * 60 * 60 * 1000;
const CACHE_RETENTION_SECONDS = 7 * 24 * 60 * 60;
const REFRESH_WAIT_MS = 1500;
const backgroundRefreshes = new Map<string, Promise<void>>();

const browserFresh = (response: Response, cacheState: 'HIT' | 'MISS' | 'STALE' | 'BYPASS') => {
	const fresh = new Response(response.body, response);
	// A short browser copy makes immediate reloads independent of a momentary
	// network wobble. stale-if-error lets supporting mobile browsers reuse the
	// last working page instead of showing a generic server error.
	fresh.headers.set('Cache-Control', 'private, max-age=60, stale-if-error=86400');
	fresh.headers.set('CDN-Cache-Control', 'no-cache');
	fresh.headers.set('X-JV-Edge-Cache', cacheState);
	return fresh;
};

const isHtml = (response: Response) =>
	response.ok && (response.headers.get('content-type') || '').includes('text/html');

async function materializeHtml(response: Response): Promise<Response> {
	if (!isHtml(response)) return response;
	// Astro can stream HTML. Buffering this ~100 KB document at the edge means a
	// customer never receives half a page and then waits on a stalled render.
	const body = await response.arrayBuffer();
	const headers = new Headers(response.headers);
	headers.set('Content-Length', String(body.byteLength));
	return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

async function storeHtml(cacheKey: Request, response: Response, releaseId: string) {
	if (!isHtml(response)) return;
	const edgeCopy = new Response(response.body, response);
	edgeCopy.headers.set('Cache-Control', `public, max-age=${CACHE_RETENTION_SECONDS}`);
	edgeCopy.headers.set('CDN-Cache-Control', `public, max-age=${CACHE_RETENTION_SECONDS}`);
	edgeCopy.headers.set('X-JV-Release', releaseId);
	edgeCopy.headers.set('X-JV-Cached-At', String(Date.now()));
	await caches.default.put(cacheKey, edgeCopy);
}

// Prerendered pages are served by the asset router only at their canonical
// trailing-slash path; a shared link like /products/foo (no slash) falls
// through to the server and would 404. Redirect it to the canonical form.
export const onRequest = defineMiddleware(async (context, next) => {
  const url = new URL(context.request.url);
  const p = url.pathname;
  const isApi = p.startsWith("/api/");
  const hasExt = /\.[a-zA-Z0-9]+$/.test(p);
  if (!isApi && !hasExt && !p.endsWith("/")) {
    return context.redirect(p + "/" + url.search, 301);
  }
	if (p.startsWith('/owner/') || p.startsWith('/api/owner/')) {
		return ownerResponse(await next());
	}

	const cacheable = context.request.method === 'GET' &&
		(url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') &&
		!bypassStorefrontHtmlCache(url) &&
		(p === '/' || /^\/products\/[a-z0-9-]+\/$/.test(p));
	// The stable cache key retains one known-good page across refresh windows and
	// deployments. Release and timestamp headers decide whether it is fresh; an
	// older copy is used only as an emergency fallback while regeneration runs.
	const releaseId = (env as unknown as { CF_VERSION_METADATA?: { id?: string } }).CF_VERSION_METADATA?.id || 'local';
	const cacheKey = cacheable ? storefrontHtmlCacheKey(url.origin, p) : null;
	let fallback: Response | null = null;
	let fallbackSameRelease = false;
	if (cacheKey) {
		try {
			const cached = await caches.default.match(cacheKey);
			if (cached) {
				const cachedAt = Number(cached.headers.get('X-JV-Cached-At') || 0);
				const sameRelease = cached.headers.get('X-JV-Release') === releaseId;
				if (sameRelease && cachedAt > 0 && Date.now() - cachedAt < CACHE_FRESH_MS) {
					return browserFresh(cached, 'HIT');
				}
				fallback = cached;
				fallbackSameRelease = sameRelease;
			}
		} catch {}
	}

	if (!cacheKey || !fallback) {
		const response = await materializeHtml(await next());
		if (cacheKey && isHtml(response)) {
			try { waitUntil(storeHtml(cacheKey, response.clone(), releaseId).catch(() => {})); } catch {}
			return browserFresh(response, 'MISS');
		}
		return response;
	}

	// A same-release page only became stale because its short freshness window
	// elapsed. Serve that known-good copy immediately and refresh it once in the
	// background. Product mutations explicitly invalidate this exact cache key,
	// so customers never need to wait on routine catalogue revalidation.
	if (fallbackSameRelease) {
		const refreshKey = cacheKey.url;
		let refresh = backgroundRefreshes.get(refreshKey);
		if (!refresh) {
			refresh = next()
				.then(materializeHtml)
				.then(async (response) => {
					if (isHtml(response)) await storeHtml(cacheKey, response, releaseId);
				})
				.catch(() => {})
				.finally(() => {
					backgroundRefreshes.delete(refreshKey);
				});
			backgroundRefreshes.set(refreshKey, refresh);
		}
		try { waitUntil(refresh); } catch {}
		return browserFresh(fallback, 'STALE');
	}

	// A stale working page is available. Give regeneration a short chance to
	// finish after a deployment. If it stalls or fails, return the previous
	// release and let the refresh complete in the background for the next visit.
	const render = next()
		.then(materializeHtml)
		.then((response) => ({ kind: 'response' as const, response }))
		.catch((error: unknown) => ({ kind: 'error' as const, error }));
	let timeoutId: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<{ kind: 'timeout' }>((resolve) => {
		timeoutId = setTimeout(() => resolve({ kind: 'timeout' }), REFRESH_WAIT_MS);
	});
	const result = await Promise.race([render, timeout]);
	if (timeoutId) clearTimeout(timeoutId);

	if (result.kind === 'timeout') {
		try {
			waitUntil(render.then(async (late) => {
				if (late.kind === 'response' && isHtml(late.response)) {
					await storeHtml(cacheKey, late.response, releaseId).catch(() => {});
				}
			}));
		} catch {}
		return browserFresh(fallback, 'STALE');
	}
	if (result.kind === 'error' || result.response.status >= 500) {
		return browserFresh(fallback, 'STALE');
	}
	if (isHtml(result.response)) {
		try { waitUntil(storeHtml(cacheKey, result.response.clone(), releaseId).catch(() => {})); } catch {}
		return browserFresh(result.response, 'MISS');
	}
	return result.response;
});
