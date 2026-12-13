import assert from 'node:assert/strict';
import test from 'node:test';
import { canAccessPath, defaultPathForRole, resourceForPath } from '../src/lib/permissions.ts';

test('maps detail routes to their parent permission resource', () => {
	assert.equal(resourceForPath('/orders/JS00003'), 'orders');
	assert.equal(resourceForPath('/customers/10003'), 'customers');
	assert.equal(resourceForPath('/analytics?range=30d'), 'analytics');
	assert.equal(resourceForPath('/recovery?method=prepaid'), 'recovery');
	assert.equal(resourceForPath('/api/recovery'), 'recovery');
});

test('owner, analyst, support, and viewer boundaries minimize data exposure', () => {
	assert.equal(canAccessPath('owner', '/system'), true);
	assert.equal(canAccessPath('analyst', '/analytics'), true);
	assert.equal(canAccessPath('analyst', '/orders'), false);
	assert.equal(canAccessPath('support', '/orders/JS00003'), true);
	assert.equal(canAccessPath('support', '/products/sugar-nabhi-oil'), true);
	assert.equal(canAccessPath('support', '/acquisition'), false);
	assert.equal(canAccessPath('viewer', '/products'), true);
	assert.equal(canAccessPath('viewer', '/customers'), false);
	assert.equal(defaultPathForRole('viewer'), '/analytics');
});

test('caller recovery details are limited to owner and support', () => {
	assert.equal(canAccessPath('owner', '/recovery'), true);
	assert.equal(canAccessPath('support', '/recovery?method=cod'), true);
	assert.equal(canAccessPath('support', '/api/recovery'), true);
	assert.equal(canAccessPath('analyst', '/recovery'), false);
	assert.equal(canAccessPath('viewer', '/recovery'), false);
});

test('operations monitoring is owner-only; Studio notes follow orders permission', () => {
	assert.equal(canAccessPath('owner', '/operations'), true);
	assert.equal(canAccessPath('support', '/operations'), false);
	assert.equal(canAccessPath('analyst', '/operations'), false);
	assert.equal(canAccessPath('viewer', '/operations'), false);
	assert.equal(canAccessPath('support', '/api/notes'), true);
	assert.equal(canAccessPath('viewer', '/api/notes'), false);
});

test('checkout intelligence follows aggregate analytics roles', () => {
	assert.equal(canAccessPath('owner', '/checkout'), true);
	assert.equal(canAccessPath('analyst', '/checkout'), true);
	assert.equal(canAccessPath('viewer', '/checkout'), true);
	assert.equal(canAccessPath('support', '/checkout'), false);
});
