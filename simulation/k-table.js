'use strict';

// K(Re) table written by the CFD solver's `step_k` tool. Pure functions, no DOM.
// Format: { format: 'pipeflow-k-table', version: 1,
//           geometry: 'planar-sudden-expansion', areaRatio, points: [{ re, K }] }

/** Allowed relative difference between the table's and the fitting's area ratio. */
export const AREA_RATIO_TOL = 0.1;

/** Validates untrusted data and returns a clean copy. Throws on anything invalid. */
export function parseKTable(data) {
	if (data?.format !== 'pipeflow-k-table' || data.version !== 1) {
		throw new Error('Not a PipeFlow K table (version 1)');
	}
	if (data.geometry !== 'planar-sudden-expansion') {
		throw new Error('Unsupported K table geometry');
	}
	const { areaRatio, points } = data;
	if (!(Number.isFinite(areaRatio) && areaRatio > 0 && areaRatio < 1)) {
		throw new Error('areaRatio must be between 0 and 1');
	}
	if (!Array.isArray(points) || points.length < 2 || points.length > 200) {
		throw new Error('K table needs 2 to 200 points');
	}
	const clean = points.map(p => {
		const re = p?.re, K = p?.K;
		if (!(Number.isFinite(re) && re > 0 && Number.isFinite(K) && K >= 0)) {
			throw new Error('Invalid point in K table');
		}
		return { re, K };
	}).sort((a, b) => a.re - b.re);

	if (clean.some((p, i) => i > 0 && p.re === clean[i - 1].re)) {
		throw new Error('Duplicate Re in K table');
	}
	return { format: data.format, version: 1, geometry: data.geometry, areaRatio, points: clean };
}

export function areaRatioMatches(table, d_small, d_large) {
	const ratio = (d_small / d_large) ** 2;
	return Math.abs(table.areaRatio - ratio) <= AREA_RATIO_TOL * ratio;
}

/** Linear in log(Re). Returns null outside the table: no extrapolation. */
export function lookupK(table, Re) {
	const pts = table.points;
	if (!(Re >= pts[0].re && Re <= pts[pts.length - 1].re)) return null;
	const i = Math.max(1, pts.findIndex(p => p.re >= Re));
	const a = pts[i - 1], b = pts[i];
	const t = (Math.log(Re) - Math.log(a.re)) / (Math.log(b.re) - Math.log(a.re));
	return a.K + t * (b.K - a.K);
}
