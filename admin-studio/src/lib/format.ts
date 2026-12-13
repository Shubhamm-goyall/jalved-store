const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function groupIndian(value: number): string {
	const rounded = Math.round(Math.abs(value));
	const digits = String(rounded);
	if (digits.length <= 3) return `${value < 0 ? '-' : ''}${digits}`;
	const tail = digits.slice(-3);
	const head = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
	return `${value < 0 ? '-' : ''}${head},${tail}`;
}

export const money = (value: number) => `₹${groupIndian(value)}`;
export const number = (value: number) => groupIndian(value);
export const percent = (value: number, digits = value > 0 && value < 10 ? 1 : 0) => `${value.toFixed(digits)}%`;

export function compactMoney(value: number): string {
	if (Math.abs(value) >= 100000) return `₹${(value / 100000).toFixed(1)}L`;
	if (Math.abs(value) >= 1000) return `₹${(value / 1000).toFixed(1)}k`;
	return money(value);
}

export function dateTime(value: string | null | undefined): string {
	if (!value) return '—';
	const parsed = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
	if (Number.isNaN(parsed.getTime())) return value;
	const ist = new Date(parsed.getTime() + 330 * 60000);
	const pad = (part: number) => String(part).padStart(2, '0');
	return `${pad(ist.getUTCDate())} ${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}, ${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}`;
}

export function shortDate(value: string): string {
	const parsed = new Date(`${value.slice(0, 10)}T00:00:00Z`);
	return `${parsed.getUTCDate()} ${MONTHS[parsed.getUTCMonth()]}`;
}

export function relativeAge(value: string | null | undefined, now = Date.now()): string {
	if (!value) return 'Never';
	const parsed = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`).getTime();
	if (!Number.isFinite(parsed)) return 'Unknown';
	const minutes = Math.max(0, Math.floor((now - parsed) / 60000));
	if (minutes < 1) return 'Just now';
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	return `${days}d ago`;
}

export function initials(name: string): string {
	return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() || '').join('') || 'JV';
}
