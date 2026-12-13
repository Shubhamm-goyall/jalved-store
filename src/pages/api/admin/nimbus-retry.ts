import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isAuthed } from '../../../lib/admin-auth';
import { pushOrderToNimbus, nimbusConfigured } from '../../../lib/nimbus';

export const prerender = false;

type Row = {
	order_number: string; name: string; phone: string; address: string; landmark: string | null;
	pincode: string; city: string; state: string; total: number; items_json: string; payment_method: string;
	nimbus_account_id: string | null;
	nimbus_status: string | null;
	nimbus_id: string | null;
};

// Re-push eligible orders that aren't yet on Nimbus (COD, or paid online).
// Admin-gated. Returns per-order results. Accepts ?order=JS00001 to retry one,
// and ?order=JS00001&force=1 to re-push one that is already on Nimbus.
export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return new Response('Unauthorized', { status: 401 });
	if (!(await nimbusConfigured())) return Response.json({ ok: false, error: 'Nimbus not configured — enter credentials in Settings.' });

	const params = new URL(request.url).searchParams;
	const one = params.get('order');
	// Re-pushing an order that Nimbus already accepted creates a SECOND shipment
	// carrying the same order number, and the UPDATE below then overwrites
	// nimbus_id — so the original shipment is orphaned and invisible to us. The
	// bulk branch has always filtered on this; the single-order branch did not,
	// which is the only way a duplicate could be created. Deliberate re-pushes
	// (say, after cancelling the first shipment in Nimbus) must now opt in with
	// force=1, and the response reports the id being replaced.
	const force = params.get('force') === '1';
	const ELIGIBLE = `(nimbus_status IS NULL OR nimbus_status = 'failed')`;
	const db = env.DB;
	const where = one
		? (force ? `order_number = ?` : `order_number = ? AND ${ELIGIBLE}`)
		: `${ELIGIBLE} AND (payment_method = 'cod' OR payment_status = 'paid')`;
	const binds = one ? [one] : [];
	const rows = (await db
		.prepare(`SELECT order_number,name,phone,address,landmark,pincode,city,state,total,items_json,payment_method,nimbus_account_id,nimbus_status,nimbus_id FROM orders WHERE ${where} ORDER BY id DESC LIMIT 25`)
		.bind(...binds)
		.all<Row>()).results || [];

	// A named order that matched nothing is almost always one already on Nimbus.
	// Say so explicitly: silently reporting "attempted: 0" is what would send an
	// operator hunting for another way to re-push it.
	if (one && rows.length === 0) {
		const existing = await db
			.prepare(`SELECT nimbus_status,nimbus_id,nimbus_awb FROM orders WHERE order_number=?`)
			.bind(one)
			.first<{ nimbus_status: string | null; nimbus_id: string | null; nimbus_awb: string | null }>();
		if (!existing) return Response.json({ ok: false, error: `Order ${one} not found.` }, { status: 404 });
		return Response.json({
			ok: false,
			skipped: true,
			order: one,
			error: `${one} is already on Nimbus (shipment ${existing.nimbus_id || 'unknown'}${existing.nimbus_awb ? `, AWB ${existing.nimbus_awb}` : ', no AWB yet'}). Re-pushing would create a second shipment with the same order number. Cancel the existing shipment in Nimbus first, then repeat with &force=1.`,
			nimbusStatus: existing.nimbus_status,
			nimbusId: existing.nimbus_id,
			nimbusAwb: existing.nimbus_awb,
		});
	}

	const results: { order: string; ok: boolean; id?: string; error?: string; replacedNimbusId?: string }[] = [];
	for (const o of rows) {
		let items: { title: string; variant?: string; price: number; qty: number; slug: string }[] = [];
		try { items = JSON.parse(o.items_json || '[]'); } catch { items = []; }
		const np = await pushOrderToNimbus({
			orderNumber: o.order_number, name: o.name, phone: o.phone, address: o.address, landmark: o.landmark,
			pincode: o.pincode, city: o.city, state: o.state,
			paymentMethod: o.payment_method === 'cod' ? 'cod' : 'online_requested', total: o.total, items,
		}, o.nimbus_account_id);
		await db.prepare(
			`UPDATE orders
			    SET nimbus_status=?,nimbus_id=?,nimbus_awb=?,nimbus_error=?,
			        nimbus_account_id=COALESCE(?,nimbus_account_id)
			  WHERE order_number=?`
		).bind(
			np.ok ? 'pushed' : 'failed',
			np.orderId || np.id || null,
			np.awb || null,
			np.ok ? null : np.error || 'unknown',
			np.accountId || null,
			o.order_number,
		).run();
		// On a forced re-push the previous shipment id is being overwritten; it is
		// still live in Nimbus, so hand it back rather than losing it silently.
		const replaced = np.ok && o.nimbus_id && o.nimbus_id !== (np.orderId || np.id) ? o.nimbus_id : undefined;
		results.push({ order: o.order_number, ok: np.ok, id: np.id, error: np.error, replacedNimbusId: replaced });
	}
	const succeeded = results.filter((r) => r.ok).length;
	return Response.json({ ok: true, attempted: results.length, succeeded, results });
};
