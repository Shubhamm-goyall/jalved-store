import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin-auth';
import { resolveNimbusCreds, testNimbusConnection } from '../../../lib/nimbus';

export const prerender = false;

// Read-only diagnostic. Calls the documented warehouse-list endpoint and never
// creates an order, shipment, pickup, or label.
export const GET: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return new Response('Unauthorized', { status: 401 });

	const credentials = await resolveNimbusCreds();
	const result = await testNimbusConnection();
	return Response.json({
		...result,
		configured: {
			hasApiKey: !!credentials.apiKey,
			pickupWarehouseId: credentials.pickupWarehouseId || '(unset)',
			rtoWarehouseId: credentials.rtoWarehouseId || credentials.pickupWarehouseId || '(unset)',
		},
	});
};
