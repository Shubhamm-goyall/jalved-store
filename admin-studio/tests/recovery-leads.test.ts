import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { capturedRecoverySql, consolidateRecoveryLeads, pendingRecoverySql } from '../src/lib/recovery-leads.ts';

function setup() {
	const db = new DatabaseSync(':memory:');
	db.exec(`
		CREATE TABLE orders (id INTEGER PRIMARY KEY, phone TEXT NOT NULL);
		CREATE TABLE abandoned_checkouts (
			id INTEGER PRIMARY KEY, updated_at TEXT, checkout_mode TEXT, name TEXT, phone TEXT, address TEXT,
			landmark TEXT, pincode TEXT, city TEXT, state TEXT, slug TEXT, product_title TEXT, variant_title TEXT,
			price REAL, recovered INTEGER DEFAULT 0
		);
		CREATE TABLE pending_payments (
			txnid TEXT PRIMARY KEY, created_at TEXT, provider TEXT, status TEXT, payload TEXT, amount REAL
		);
		CREATE INDEX idx_orders_phone_last10
			ON orders(substr(replace(replace(replace(replace(replace(trim(phone),'+',''),' ',''),'-',''),'(',''),')',''),-10));
	`);
	return db;
}

test('recovery order exclusion uses the normalized phone expression index', () => {
	const db = setup();
	const plan = db.prepare(`EXPLAIN QUERY PLAN ${capturedRecoverySql('1=1')}`).all() as Array<{ detail: string }>;
	assert.ok(plan.some((row) => row.detail.includes('idx_orders_phone_last10')), JSON.stringify(plan));
	db.close();
});

const capture = (db: DatabaseSync, values: (string | number)[]) => db.prepare(`INSERT INTO abandoned_checkouts
	(id,updated_at,checkout_mode,name,phone,address,pincode,city,state,slug,product_title,variant_title,price,recovered)
	VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0)`).run(...values);

const payload = (phone: string, name = 'Intent Customer') => JSON.stringify({
	name, phone, address: '12 Complete Street', pincode: '110001', city: 'Delhi', state: 'Delhi',
	items: [{ slug: 'sugar-nabhi-oil', title: 'Sugar Nabhi Oil', variant: 'Pack of 1' }],
});

test('recovery eligibility excludes every completed customer and incomplete capture', () => {
	const db = setup();
	db.exec(`INSERT INTO orders (phone) VALUES ('9000000001'),('+91 9000000005');`);
	capture(db, [1,'2026-07-16 10:00:00','prepaid','Already Ordered','9000000001','Valid Address','110001','Delhi','Delhi','sugar-nabhi-oil','Sugar Oil','Pack 1',599]);
	capture(db, [2,'2026-07-16 10:00:00','cod','Partial Person','9000000003','Valid Address','','Delhi','Delhi','sugar-nabhi-oil','Sugar Oil','Pack 1',699]);
	capture(db, [3,'2026-07-16 10:00:00','cod','Genuine Person','9000000004','Valid Address','110001','Delhi','Delhi','sugar-nabhi-oil','Sugar Oil','Pack 1',699]);
	db.prepare(`INSERT INTO pending_payments VALUES (?,?,?,?,?,?)`).run('PAID-PHONE','2026-07-16 11:00:00','cashfree','pending',payload('9000000005'),599);
	db.prepare(`INSERT INTO pending_payments VALUES (?,?,?,?,?,?)`).run('PROCESSING','2026-07-16 11:00:00','cashfree','processing',payload('9000000007'),599);
	const captured = db.prepare(capturedRecoverySql('1=1')).all() as Array<{ phone: string }>;
	const pending = db.prepare(pendingRecoverySql('1=1')).all() as Array<{ phone: string }>;
	assert.deepEqual(captured.map((row)=>row.phone), ['9000000004']);
	assert.deepEqual(pending, []);
	db.close();
});

test('recovery consolidation produces one stable card per phone using latest intent', () => {
	const leads = consolidateRecoveryLeads([
		{ key:'cod:1', phone:'9000000010', created_at:'2026-07-16 10:00:00', source:'checkout_capture' as const, method:'cod' },
		{ key:'prepaid:2', phone:'9000000010', created_at:'2026-07-16 11:00:00', source:'pending_payment' as const, method:'prepaid' },
		{ key:'cod:3', phone:'9000000020', created_at:'2026-07-16 09:00:00', source:'checkout_capture' as const, method:'cod' },
	]);
	assert.equal(leads.length, 2);
	const first = leads.find((lead)=>lead.phone==='9000000010');
	assert.equal(first?.key, 'recovery:9000000010');
	assert.equal(first?.method, 'prepaid');
	assert.deepEqual(first?.aliases, ['prepaid:2','cod:1']);
});

test('gateway attempt wins a timestamp tie without creating a duplicate person', () => {
	const leads = consolidateRecoveryLeads([
		{ key:'cod:1', phone:'9000000030', created_at:'2026-07-16 10:00:00', source:'checkout_capture' as const, method:'cod' },
		{ key:'prepaid:2', phone:'9000000030', created_at:'2026-07-16 10:00:00', source:'pending_payment' as const, method:'prepaid' },
	]);
	assert.equal(leads.length, 1);
	assert.equal(leads[0].method, 'prepaid');
});

test('exact customer identity collapses an obvious phone typo into one caller card', () => {
	const leads = consolidateRecoveryLeads([
		{ key:'cod:1', phone:'9000000040', created_at:'2026-07-16 10:00:00', source:'checkout_capture' as const, method:'cod', name:'Agnes D Silva', address:'12 Complete Street', pincode:'110001' },
		{ key:'cod:2', phone:'9000000041', created_at:'2026-07-16 09:59:00', source:'checkout_capture' as const, method:'cod', name:'Agnes D. Silva', address:'12, Complete Street', pincode:'110001' },
		{ key:'cod:3', phone:'9000000042', created_at:'2026-07-16 09:58:00', source:'checkout_capture' as const, method:'cod', name:'Another Person', address:'12 Complete Street', pincode:'110001' },
	]);
	assert.equal(leads.length, 2);
	assert.equal(leads[0].phone, '9000000040');
	assert.deepEqual(leads[0].aliases, ['cod:1','cod:2','recovery:9000000041']);
});
