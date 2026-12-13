export type RecoveryCandidateBase = {
	key: string;
	phone: string;
	created_at: string;
	source: 'checkout_capture' | 'pending_payment';
	name?: string;
	address?: string;
	pincode?: string;
};

const normalizedOrderPhone = (column: string) =>
	`substr(replace(replace(replace(replace(replace(trim(${column}),'+',''),' ',''),'-',''),'(',''),')',''),-10)`;

/**
 * Caller leads must contain a complete, usable checkout address and must not
 * belong to anyone who has ever placed an order. The order exclusion is not
 * range-bound: an older or newer COD/prepaid order removes the person from
 * recovery immediately.
 */
export function capturedRecoverySql(rangeSql: string): string {
	return `SELECT a.id,a.updated_at created_at,a.checkout_mode,a.name,a.phone,a.address,a.landmark,a.pincode,a.city,a.state,a.slug,
		a.product_title product,a.variant_title variant,a.price amount FROM abandoned_checkouts a
		WHERE a.recovered=0
		  AND ${rangeSql}
		  AND length(trim(a.phone))=10 AND trim(a.phone) NOT GLOB '*[^0-9]*'
		  AND length(trim(COALESCE(a.name,'')))>=2
		  AND length(trim(COALESCE(a.address,'')))>=5
		  AND length(trim(COALESCE(a.pincode,'')))=6 AND trim(a.pincode) NOT GLOB '*[^0-9]*'
		  AND length(trim(COALESCE(a.city,'')))>=2
		  AND length(trim(COALESCE(a.state,'')))>=2
		  AND length(trim(COALESCE(a.slug,'')))>=2
		  AND COALESCE(a.price,0)>0
		  AND NOT EXISTS (SELECT 1 FROM orders o WHERE ${normalizedOrderPhone('o.phone')}=trim(a.phone))
		ORDER BY a.updated_at DESC LIMIT 500`;
}

export function pendingRecoverySql(rangeSql: string): string {
	const phone = `trim(CAST(json_extract(p.payload,'$.phone') AS TEXT))`;
	return `SELECT p.txnid,p.created_at,COALESCE(p.provider,'payu') provider,
		json_extract(p.payload,'$.name') name,${phone} phone,json_extract(p.payload,'$.address') address,
		json_extract(p.payload,'$.landmark') landmark,json_extract(p.payload,'$.pincode') pincode,json_extract(p.payload,'$.city') city,
		json_extract(p.payload,'$.state') state,json_extract(p.payload,'$.items[0].slug') slug,
		json_extract(p.payload,'$.items[0].title') product,json_extract(p.payload,'$.items[0].variant') variant,p.amount
		FROM pending_payments p
		WHERE json_valid(p.payload)
		  AND ${rangeSql}
		  AND COALESCE(p.status,'pending') NOT IN ('processing','paid_notified','paid','success')
		  AND length(${phone})=10 AND ${phone} NOT GLOB '*[^0-9]*'
		  AND length(trim(COALESCE(json_extract(p.payload,'$.name'),'')))>=2
		  AND length(trim(COALESCE(json_extract(p.payload,'$.address'),'')))>=5
		  AND length(trim(COALESCE(json_extract(p.payload,'$.pincode'),'')))=6
		  AND trim(COALESCE(json_extract(p.payload,'$.pincode'),'')) NOT GLOB '*[^0-9]*'
		  AND length(trim(COALESCE(json_extract(p.payload,'$.city'),'')))>=2
		  AND length(trim(COALESCE(json_extract(p.payload,'$.state'),'')))>=2
		  AND length(trim(COALESCE(json_extract(p.payload,'$.items[0].slug'),'')))>=2
		  AND COALESCE(p.amount,0)>0
		  AND NOT EXISTS (SELECT 1 FROM orders o WHERE ${normalizedOrderPhone('o.phone')}=${phone})
		ORDER BY p.created_at DESC LIMIT 500`;
}

/**
 * One person, one caller card. The newest complete intent wins; an actual
 * gateway attempt wins only when timestamps tie. The stable phone-based key
 * keeps caller notes attached even if the customer's latest product/method
 * changes, while aliases preserve older per-attempt notes during migration.
 */
export function consolidateRecoveryLeads<T extends RecoveryCandidateBase>(candidates: T[]): Array<T & { aliases: string[] }> {
	const ranked = [...candidates]
		.filter((lead) => /^\d{10}$/.test(lead.phone))
		.sort((left, right) => {
			const byTime = right.created_at.localeCompare(left.created_at);
			if (byTime) return byTime;
			return Number(right.source === 'pending_payment') - Number(left.source === 'pending_payment');
		});
	const cleanIdentityPart = (value: string | undefined) => (value || '')
		.normalize('NFKC').toLocaleLowerCase('en-IN').replace(/[^\p{L}\p{N}]+/gu, '');
	const fingerprint = (candidate: T) => {
		const name = cleanIdentityPart(candidate.name);
		const address = cleanIdentityPart(candidate.address);
		const pincode = cleanIdentityPart(candidate.pincode);
		return name.length >= 3 && address.length >= 8 && /^\d{6}$/.test(pincode) ? `${name}|${address}|${pincode}` : '';
	};

	// Connect attempts that share a phone OR a strong identity fingerprint.
	// This catches obvious phone-number typos without merging people merely for
	// having a similar name, city, product, or pincode.
	const parent = ranked.map((_, index) => index);
	const find = (index: number): number => parent[index] === index ? index : (parent[index] = find(parent[index]));
	const unite = (left: number, right: number) => {
		const leftRoot = find(left);
		const rightRoot = find(right);
		if (leftRoot === rightRoot) return;
		const winner = Math.min(leftRoot, rightRoot);
		parent[leftRoot === winner ? rightRoot : leftRoot] = winner;
	};
	const phoneOwner = new Map<string, number>();
	const fingerprintOwner = new Map<string, number>();
	ranked.forEach((candidate, index) => {
		const existingPhone = phoneOwner.get(candidate.phone);
		if (existingPhone == null) phoneOwner.set(candidate.phone, index); else unite(index, existingPhone);
		const identity = fingerprint(candidate);
		if (!identity) return;
		const existingIdentity = fingerprintOwner.get(identity);
		if (existingIdentity == null) fingerprintOwner.set(identity, index); else unite(index, existingIdentity);
	});

	const groups = new Map<number, number[]>();
	ranked.forEach((_, index) => {
		const root = find(index);
		const group = groups.get(root) || [];
		group.push(index);
		groups.set(root, group);
	});
	return [...groups.values()].map((indexes) => {
		const winner = ranked[indexes[0]];
		const aliases = [...new Set([
			...indexes.map((index) => ranked[index].key),
			...indexes.map((index) => `recovery:${ranked[index].phone}`).filter((key) => key !== `recovery:${winner.phone}`),
		])];
		return { ...winner, key: `recovery:${winner.phone}`, aliases };
	});
}
