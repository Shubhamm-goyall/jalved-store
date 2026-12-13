/**
 * Reporting timezones offered per product.
 *
 * Fixed UTC offsets, not IANA names: the Workers runtime ships trimmed ICU, so
 * `Intl.DateTimeFormat` with a `timeZone` throws at the edge (it took the
 * storefront admin down once already), and SQLite's `date(...)` only accepts
 * fixed modifiers such as '+330 minutes'. Zones that observe DST therefore get
 * a standard and a daylight entry, so the operator picks the one in force.
 */
export type ReportingTimezone = { id: string; label: string; offsetMinutes: number };

export const DEFAULT_TIMEZONE_ID = 'ist';

export const REPORTING_TIMEZONES: ReportingTimezone[] = [
	{ id: 'ist', label: 'India (IST, UTC+5:30)', offsetMinutes: 330 },
	{ id: 'utc', label: 'UTC', offsetMinutes: 0 },
	{ id: 'gst', label: 'UAE / Gulf (UTC+4)', offsetMinutes: 240 },
	{ id: 'npt', label: 'Nepal (UTC+5:45)', offsetMinutes: 345 },
	{ id: 'bst-dhaka', label: 'Bangladesh (UTC+6)', offsetMinutes: 360 },
	// Vietnam runs Indochina Time year-round — no DST, so one entry covers it
	// (Thailand, Cambodia and Laos sit on the same offset).
	{ id: 'ict', label: 'Vietnam / Indochina (ICT, UTC+7)', offsetMinutes: 420 },
	{ id: 'sgt', label: 'Singapore / Malaysia (UTC+8)', offsetMinutes: 480 },
	{ id: 'aest', label: 'Australia East — standard (UTC+10)', offsetMinutes: 600 },
	{ id: 'aedt', label: 'Australia East — daylight (UTC+11)', offsetMinutes: 660 },
	{ id: 'gmt-uk', label: 'UK — winter GMT (UTC+0)', offsetMinutes: 0 },
	{ id: 'bst-uk', label: 'UK — summer BST (UTC+1)', offsetMinutes: 60 },
	{ id: 'cet', label: 'Europe Central — winter (UTC+1)', offsetMinutes: 60 },
	{ id: 'cest', label: 'Europe Central — summer (UTC+2)', offsetMinutes: 120 },
	{ id: 'est', label: 'US Eastern — winter EST (UTC−5)', offsetMinutes: -300 },
	{ id: 'edt', label: 'US Eastern — summer EDT (UTC−4)', offsetMinutes: -240 },
	{ id: 'cst-us', label: 'US Central — winter (UTC−6)', offsetMinutes: -360 },
	{ id: 'cdt-us', label: 'US Central — summer (UTC−5)', offsetMinutes: -300 },
	{ id: 'pst', label: 'US Pacific — winter PST (UTC−8)', offsetMinutes: -480 },
	{ id: 'pdt', label: 'US Pacific — summer PDT (UTC−7)', offsetMinutes: -420 },
];

const BY_ID = new Map(REPORTING_TIMEZONES.map((zone) => [zone.id, zone]));

export function timezoneById(id: string | null | undefined): ReportingTimezone {
	return BY_ID.get(String(id || '')) || BY_ID.get(DEFAULT_TIMEZONE_ID)!;
}

export function isReportingTimezone(id: string): boolean {
	return BY_ID.has(id);
}

/** SQLite date() modifier for an offset, e.g. 330 -> "+330 minutes". */
export function sqliteOffsetModifier(offsetMinutes: number): string {
	const safe = Number.isFinite(offsetMinutes) ? Math.trunc(offsetMinutes) : 330;
	const bounded = Math.max(-720, Math.min(840, safe));
	return `${bounded >= 0 ? '+' : '-'}${Math.abs(bounded)} minutes`;
}
