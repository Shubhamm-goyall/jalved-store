import type { APIRoute } from 'astro';
export const prerender = false;

// PayU is retained only for callbacks/reconciliation of payment attempts that
// pre-date the Cashfree migration. No new PayU checkout can be created.
export const POST: APIRoute = async () => {
	return new Response(JSON.stringify({ error: 'PayU checkout has been retired. Please use Cashfree.' }), {
		status: 410,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
		},
	});
};
