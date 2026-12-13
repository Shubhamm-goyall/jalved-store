export const REPORTING_PERIODS = [
	{ key: 'today', label: 'Today' },
	{ key: 'yesterday', label: 'Yesterday' },
	{ key: '2d', label: 'Today and yesterday' },
	{ key: '7d', label: 'Last 7 days' },
	{ key: '14d', label: 'Last 14 days' },
	{ key: '28d', label: 'Last 28 days' },
	{ key: '30d', label: 'Last 30 days' },
	{ key: 'this_week', label: 'This week' },
	{ key: 'last_week', label: 'Last week' },
	{ key: 'this_month', label: 'This month' },
	{ key: 'last_month', label: 'Last month' },
	{ key: '90d', label: 'Last 90 days' },
	{ key: 'all', label: 'All time' },
] as const;

export type RangeKey = typeof REPORTING_PERIODS[number]['key'];
export type DateRange = { key: RangeKey | 'custom'; from: string; to: string };
export type DateRangeInput = RangeKey | DateRange;

/** Rolling day presets include the current local calendar day. */
const ROLLING_DAYS = { today: 0, '2d': 1, '7d': 6, '14d': 13, '28d': 27, '30d': 29, '90d': 89 } as const;
const RANGE_KEYS = new Set<string>(REPORTING_PERIODS.map(({ key }) => key));

// Range windows are cut at LOCAL midnight, so they need the same offset the day
// buckets use. Callers reporting a product in its own zone pass that zone's
// offset; every other caller keeps IST and produces the exact SQL it did before.
export const IST_OFFSET = 330;
const modifier = (minutes: number) => `${minutes >= 0 ? '+' : '-'}${Math.abs(Math.trunc(minutes))} minutes`;

function rangeExpr(key: RangeKey, column: string, offsetMinutes: number): string {
	if (key === 'all') return '1=1';

	const local = modifier(offsetMinutes);
	const utc = modifier(-offsetMinutes);
	const startOfToday = `datetime('now','${local}','start of day','${utc}')`;
	const startOfThisWeek = `datetime('now','${local}','start of day',printf('-%d days',(CAST(strftime('%w','now','${local}') AS INTEGER)+6)%7),'${utc}')`;
	const startOfThisMonth = `datetime('now','${local}','start of month','${utc}')`;

	if (key === 'yesterday') {
		return `${column} >= datetime('now','${local}','-1 day','start of day','${utc}') AND ${column} < ${startOfToday}`;
	}
	if (key === 'this_week') return `${column} >= ${startOfThisWeek}`;
	if (key === 'last_week') {
		const startOfLastWeek = `datetime('now','${local}','start of day',printf('-%d days',((CAST(strftime('%w','now','${local}') AS INTEGER)+6)%7)+7),'${utc}')`;
		return `${column} >= ${startOfLastWeek} AND ${column} < ${startOfThisWeek}`;
	}
	if (key === 'this_month') return `${column} >= ${startOfThisMonth}`;
	if (key === 'last_month') {
		return `${column} >= datetime('now','${local}','start of month','-1 month','${utc}') AND ${column} < ${startOfThisMonth}`;
	}

	const days = ROLLING_DAYS[key];
	const back = days ? `,'-${days} days'` : '';
	return `${column} >= datetime('now','${local}'${back},'start of day','${utc}')`;
}

export function parseRange(value: string | null): RangeKey {
	return value && RANGE_KEYS.has(value) ? value as RangeKey : '30d';
}

function validDate(value: string | null): value is string {
	if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const parsed = new Date(`${value}T00:00:00Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function parseDateRange(params: URLSearchParams): DateRange {
	const key = parseRange(params.get('range'));
	const from = params.get('from');
	const to = params.get('to');
	if (params.get('range') === 'custom' && validDate(from) && validDate(to) && from <= to) return { key: 'custom', from, to };
	return { key, from: '', to: '' };
}

export function rangeQuery(range: DateRange): string {
	return range.key === 'custom' ? `range=custom&from=${range.from}&to=${range.to}` : `range=${range.key}`;
}

export function rangeCondition(range: DateRangeInput, alias = '', column = 'created_at', offsetMinutes = IST_OFFSET): string {
	const prefix = alias ? `${alias}.` : '';
	if (typeof range !== 'string' && range.key === 'custom') {
		const back = modifier(-offsetMinutes);
		return `${prefix}${column} >= datetime('${range.from}','${back}') AND ${prefix}${column} < datetime('${range.to}','+1 day','${back}')`;
	}
	const key: RangeKey = typeof range === 'string' ? range : (range.key as RangeKey);
	return rangeExpr(key, `${prefix}${column}`, offsetMinutes);
}
