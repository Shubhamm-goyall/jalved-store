export type PayuFields = Record<string, string>;

export async function sha512Hex(input: string): Promise<string> {
	const data = new TextEncoder().encode(input);
	const digest = await crypto.subtle.digest('SHA-512', data);
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function createPaymentHash(fields: PayuFields, salt: string): Promise<string> {
	return sha512Hex([
		fields.key || '', fields.txnid || '', fields.amount || '', fields.productinfo || '',
		fields.firstname || '', fields.email || '', fields.udf1 || '', fields.udf2 || '',
		fields.udf3 || '', fields.udf4 || '', fields.udf5 || '', '', '', '', '', '', salt,
	].join('|'));
}

/** PayU response hash order from its Web Checkout reverse-hashing contract. */
export async function isValidResponseHash(fields: PayuFields, salt: string): Promise<boolean> {
	if (!fields.hash) return false;
	const additionalCharges = fields.additional_charges || fields.additionalCharges || '';
	const splitInfo = fields.splitInfo || '';
	const values = [salt, fields.status || ''];
	if (splitInfo) values.push(splitInfo);
	values.push(
		'', '', '', '', '',
		fields.udf5 || '', fields.udf4 || '', fields.udf3 || '', fields.udf2 || '', fields.udf1 || '',
		fields.email || '', fields.firstname || '', fields.productinfo || '', fields.amount || '',
		fields.txnid || '', fields.key || '',
	);
	if (additionalCharges) values.unshift(additionalCharges);
	return (await sha512Hex(values.join('|'))) === fields.hash.toLowerCase();
}

type VerifyResult = { verified: boolean; status?: string; amount?: number; payuId?: string; reason?: string };

/** Server-to-server reconciliation recommended by PayU after checkout. */
export async function verifyPaymentWithPayu(args: {
	key: string;
	salt: string;
	txnid: string;
	mode?: string;
	expectedAmount: number;
}): Promise<VerifyResult> {
	const command = 'verify_payment';
	const hash = await sha512Hex(`${args.key}|${command}|${args.txnid}|${args.salt}`);
	const endpoint = args.mode === 'test'
		? 'https://test.payu.in/merchant/postservice.php?form=2'
		: 'https://info.payu.in/merchant/postservice.php?form=2';
	try {
		const response = await fetch(endpoint, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
			body: new URLSearchParams({ key: args.key, command, var1: args.txnid, hash }),
		});
		if (!response.ok) return { verified: false, reason: `verify_http_${response.status}` };
		const data = await response.json() as Record<string, unknown>;
		const details = data.transaction_details as Record<string, Record<string, unknown>> | undefined;
		const transaction = details?.[args.txnid];
		if (!transaction) return { verified: false, reason: 'verify_transaction_missing' };
		const status = String(transaction.status || '').toLowerCase();
		const unmapped = String(transaction.unmappedstatus || transaction.unmapped_status || '').toLowerCase();
		const amount = Number(transaction.amt ?? transaction.transaction_amount ?? transaction.amount);
		const amountMatches = Number.isFinite(amount) && Math.abs(amount - args.expectedAmount) < 0.005;
		const successful = status === 'success' || unmapped === 'captured';
		return {
			verified: successful && amountMatches,
			status: unmapped || status,
			amount: Number.isFinite(amount) ? amount : undefined,
			payuId: String(transaction.mihpayid || transaction.mihpayId || '') || undefined,
			reason: successful ? (amountMatches ? undefined : 'verify_amount_mismatch') : `verify_status_${unmapped || status || 'unknown'}`,
		};
	} catch (error) {
		return { verified: false, reason: error instanceof Error ? `verify_error_${error.message.slice(0, 120)}` : 'verify_error' };
	}
}
