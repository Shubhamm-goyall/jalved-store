import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isAuthed } from '../../../lib/admin-auth';

export const prerender = false;

type OrderRow = {
	id: number;
	order_number: string;
	created_at: string;
	name: string;
	phone: string;
	address: string;
	landmark: string | null;
	pincode: string;
	city: string;
	state: string;
	items_json: string;
	subtotal: number;
	total: number;
	payment_method: string;
	payment_status: string;
	status: string;
	utm_source: string | null;
	utm_campaign: string | null;
	fbclid: string | null;
};

const COLUMNS: (keyof OrderRow)[] = [
	'id',
	'order_number',
	'created_at',
	'name',
	'phone',
	'address',
	'landmark',
	'pincode',
	'city',
	'state',
	'items_json',
	'subtotal',
	'total',
	'payment_method',
	'payment_status',
	'status',
	'utm_source',
	'utm_campaign',
	'fbclid',
];

/** Quote a CSV field per RFC 4180: wrap in quotes, escape internal quotes by doubling. */
function csvField(value: unknown): string {
	if (value === null || value === undefined) return '';
	const s = String(value);
	if (/[",\n\r]/.test(s)) {
		return `"${s.replace(/"/g, '""')}"`;
	}
	return s;
}

function csvRow(values: unknown[]): string {
	return values.map(csvField).join(',') + '\r\n';
}

export const GET: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) {
		return new Response('Unauthorized', { status: 401 });
	}

	const url = new URL(request.url);
	const paymentFilter = url.searchParams.get('payment');

	try {
		const db = env.DB;
		let query = `SELECT id, order_number, created_at, name, phone, address, landmark, pincode, city, state,
			items_json, subtotal, total, payment_method, payment_status, status, utm_source, utm_campaign, fbclid
			FROM orders`;
		const bindings: unknown[] = [];
		if (paymentFilter === 'cod' || paymentFilter === 'online_requested') {
			query += ` WHERE payment_method = ?`;
			bindings.push(paymentFilter);
		}
		query += ` ORDER BY created_at DESC, id DESC`;

		const result = await db
			.prepare(query)
			.bind(...bindings)
			.all<OrderRow>();
		const rows = result.results || [];

		let csv = csvRow(COLUMNS);
		for (const row of rows) {
			csv += csvRow(COLUMNS.map((col) => row[col]));
		}

		return new Response(csv, {
			status: 200,
			headers: {
				'Content-Type': 'text/csv; charset=utf-8',
				'Content-Disposition': 'attachment; filename="orders.csv"',
			},
		});
	} catch (err) {
		console.error('[api/admin/export] failed to export orders', err);
		return new Response('Could not export orders.', { status: 500 });
	}
};
