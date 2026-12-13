import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createPaymentHash, isValidResponseHash } from '../src/lib/payu.ts';

const sha512 = (value: string) => createHash('sha512').update(value).digest('hex');

test('PayU request hash uses all five UDF slots and documented empty fields', async () => {
	const fields = {
		key: 'merchant-key', txnid: 'TX123', amount: '499.00', productinfo: 'JalVed Store Order',
		firstname: 'Test Buyer', email: 'orders@example.com', udf1: 'TX123',
	};
	const expected = sha512('merchant-key|TX123|499.00|JalVed Store Order|Test Buyer|orders@example.com|TX123||||||||||merchant-salt');
	assert.equal(await createPaymentHash(fields, 'merchant-salt'), expected);
});

test('PayU regular reverse hash validates exact documented order', async () => {
	const fields = {
		status: 'success', udf1: 'TX123', email: 'orders@example.com', firstname: 'Test Buyer',
		productinfo: 'JalVed Store Order', amount: '499.00', txnid: 'TX123', key: 'merchant-key',
		hash: sha512('merchant-salt|success||||||||||TX123|orders@example.com|Test Buyer|JalVed Store Order|499.00|TX123|merchant-key'),
	};
	assert.equal(await isValidResponseHash(fields, 'merchant-salt'), true);
	assert.equal(await isValidResponseHash({ ...fields, amount: '1.00' }, 'merchant-salt'), false);
});

test('PayU reverse hash supports additional charges and split info', async () => {
	const fields = {
		additional_charges: '10.00', status: 'success', splitInfo: '{"splitStatus":"split"}',
		udf1: 'TX456', email: 'orders@example.com', firstname: 'Buyer', productinfo: 'Order',
		amount: '509.00', txnid: 'TX456', key: 'merchant-key',
		hash: sha512('10.00|merchant-salt|success|{"splitStatus":"split"}||||||||||TX456|orders@example.com|Buyer|Order|509.00|TX456|merchant-key'),
	};
	assert.equal(await isValidResponseHash(fields, 'merchant-salt'), true);
});
