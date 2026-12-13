export type ChartDatum = { label: string; value: number };

export function chartPoints(values: number[], width = 720, height = 240, padding = 22, scaleMax?: number): Array<{ x: number; y: number }> {
	if (!values.length) return [];
	const max = Math.max(1, scaleMax || 0, ...values.map((value) => Number.isFinite(value) ? value : 0));
	const usableWidth = Math.max(1, width - padding * 2);
	const usableHeight = Math.max(1, height - padding * 2);
	return values.map((raw, index) => ({
		x: padding + (values.length === 1 ? usableWidth / 2 : index / (values.length - 1) * usableWidth),
		y: padding + usableHeight - Math.max(0, Number.isFinite(raw) ? raw : 0) / max * usableHeight,
	}));
}

export function linePath(values: number[], width = 720, height = 240, padding = 22, scaleMax?: number): string {
	return chartPoints(values, width, height, padding, scaleMax).map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
}

export function areaPath(values: number[], width = 720, height = 240, padding = 22, scaleMax?: number): string {
	const points = chartPoints(values, width, height, padding, scaleMax);
	if (!points.length) return '';
	const baseline = height - padding;
	return `${linePath(values, width, height, padding, scaleMax)} L${points.at(-1)!.x.toFixed(1)},${baseline} L${points[0].x.toFixed(1)},${baseline} Z`;
}

export function mergeDailySeries(series: Array<Array<Record<string, unknown>>>): Array<Record<string, number | string>> {
	const days = new Map<string, Record<string, number | string>>();
	for (const rows of series) {
		for (const row of rows) {
			const day = String(row.day || '');
			if (!day) continue;
			const merged = days.get(day) || { day };
			for (const [key, value] of Object.entries(row)) if (key !== 'day') merged[key] = Number(value || 0);
			days.set(day, merged);
		}
	}
	return [...days.values()].sort((a, b) => String(a.day).localeCompare(String(b.day)));
}
