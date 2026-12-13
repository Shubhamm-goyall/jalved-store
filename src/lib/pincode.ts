export type NominatimAddress = {
	postcode?: string;
	city?: string;
	town?: string;
	village?: string;
	municipality?: string;
	county?: string;
	state_district?: string;
	suburb?: string;
	state?: string;
	country_code?: string;
	'ISO3166-2-lvl4'?: string;
};

export type NominatimPlace = { display_name?: string; address?: NominatimAddress };

function clean(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

const ISO_STATE: Record<string, string> = {
	'IN-AN': 'Andaman and Nicobar Islands', 'IN-AP': 'Andhra Pradesh', 'IN-AR': 'Arunachal Pradesh', 'IN-AS': 'Assam', 'IN-BR': 'Bihar',
	'IN-CG': 'Chhattisgarh', 'IN-CH': 'Chandigarh', 'IN-DH': 'Dadra and Nagar Haveli and Daman and Diu', 'IN-DL': 'Delhi', 'IN-GA': 'Goa',
	'IN-GJ': 'Gujarat', 'IN-HP': 'Himachal Pradesh', 'IN-HR': 'Haryana', 'IN-JH': 'Jharkhand', 'IN-JK': 'Jammu and Kashmir', 'IN-KA': 'Karnataka',
	'IN-KL': 'Kerala', 'IN-LA': 'Ladakh', 'IN-LD': 'Lakshadweep', 'IN-MH': 'Maharashtra', 'IN-ML': 'Meghalaya', 'IN-MN': 'Manipur', 'IN-MP': 'Madhya Pradesh',
	'IN-MZ': 'Mizoram', 'IN-NL': 'Nagaland', 'IN-OD': 'Odisha', 'IN-PB': 'Punjab', 'IN-PY': 'Puducherry', 'IN-RJ': 'Rajasthan', 'IN-SK': 'Sikkim',
	'IN-TN': 'Tamil Nadu', 'IN-TR': 'Tripura', 'IN-TS': 'Telangana', 'IN-UK': 'Uttarakhand', 'IN-UP': 'Uttar Pradesh', 'IN-WB': 'West Bengal',
};

export function extractCity(address: NominatimAddress): string {
	const city = clean(address.city);
	if (city) return city;

	const stateDistrict = clean(address.state_district);
	if (stateDistrict) {
		return stateDistrict.replace(/\s+(City\s+)?District$/i, '').replace(/\s+Tahsil$/i, '').trim();
	}

	const county = clean(address.county);
	if (county) return county.replace(/\s+Tahsil$/i, '').trim();

	return [address.town, address.village, address.municipality, address.suburb]
		.map(clean)
		.find(Boolean) || '';
}

export function extractState(address: NominatimAddress): string {
	const state = clean(address.state);
	if (state) return state;
	const iso = clean(address['ISO3166-2-lvl4']).toUpperCase();
	return ISO_STATE[iso] || '';
}

/** Select a human-readable Indian locality and state from exact postcode results. */
export function pickNominatimLocation(places: NominatimPlace[], pin: string): { city: string; state: string } | null {
	const exact = places.filter((place) => clean(place.address?.postcode).replace(/\s/g, '') === pin);
	const candidates = exact.length ? exact : places;
	for (const place of candidates) {
		const address = place.address || {};
		if (clean(address.country_code).toLowerCase() !== 'in') continue;
		const city = extractCity(address);
		const state = extractState(address);
		if (city && state) return { city, state };
	}
	return null;
}
