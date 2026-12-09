'use strict';

/**
 * H-Q POLYNOMIAL HELPERS
 * Shared by pump.js and SimulationEngine.js.
 * Decouples Component → Engine import dependency.
 */

/**
 * Fits a second-degree H-Q polynomial using 3 points.
 * Points: (0, H_shutoff), (Q_nom, H_nom), (Q_max, 0)
 * Equation: H(Q) = a0 + a1·Q + a2·Q²
 */
export function fitHQCurve(H_shutoff, Q_nom, H_nom, Q_max) {
	const a0   = H_shutoff;

	// Geçersiz/tutarsız girişte üç noktadan geçen eğri anlamsızdır (düz ya da dışbükey eğri,
	// Q ölçeği yok). Bu durumda (0, H_shutoff) ve (Q_max, 0) noktalarından geçen basit
	// parabole düş ve bunu işaretle — UI uyarı gösterir.
	const fallback = (reason) => ({
		a0, a1: 0, a2: Q_max > 0 ? -a0 / (Q_max * Q_max) : -a0 / 1e-4, fallback: reason,
	});
	if (!(a0 > 0 && Q_max > 0))                return fallback('Shutoff head and max flow must be > 0');
	if (!(Q_nom > 0 && Q_nom < Q_max))         return fallback('Nominal flow must be between 0 and max flow');
	if (!(H_nom > 0 && H_nom < a0))            return fallback('Nominal head must be between 0 and shutoff head');

	const rhs1 = H_nom - a0;
	const rhs2 = -a0;
	// Q_nom < Q_max garanti → det = Q_nom·Q_max·(Q_max − Q_nom) > 0 (mutlak eşik gerekmez)
	const det  = Q_nom * Q_max * Q_max - Q_max * Q_nom * Q_nom;

	const a1 = (rhs1 * Q_max * Q_max - rhs2 * Q_nom * Q_nom) / det;
	const a2 = (Q_nom * rhs2 - Q_max * rhs1) / det;

	// Santrifüj pompa eğrisi içbükeydir (a2 < 0). Nominal nokta çok düşükse fit dışbükey çıkar.
	if (!(a2 < 0)) return fallback('Nominal head is too low for a centrifugal curve');

	return { a0, a1, a2 };
}

/**
 * NPSHr(Q) = c0 + c2·Q², iki katalog noktasından: (Q_nom, NPSHr_nom), (Q_max, NPSHr_max).
 * Debiyle karesel artış santrifüj pompa NPSHr eğrilerinin yaygın yaklaşımıdır.
 * Benzerlik yasaları (NPSHr ∝ n², Q ∝ n) ile bağıl devir s'de: NPSHr = c0·s² + c2·Q².
 */
export function fitNPSHr(npshr_nom, Q_nom, npshr_max, Q_max) {
	if (!(Q_max > Q_nom && Q_nom > 0) || !(npshr_nom >= 0) || !(npshr_max >= npshr_nom)) {
		return { c0: Math.max(0, npshr_nom || 0), c2: 0 };
	}
	const c2 = (npshr_max - npshr_nom) / (Q_max * Q_max - Q_nom * Q_nom);
	const c0 = npshr_nom - c2 * Q_nom * Q_nom;
	return { c0, c2 };
}

export function evalNPSHr(npshr, Q, s = 1) {
	if (!npshr) return 0;
	return Math.max(0, npshr.c0 * s * s + npshr.c2 * Q * Q);
}

/**
 * Evaluates the H-Q polynomial at a given Q and relative speed s = n/n_nom.
 * Affinity laws (Q ∝ n, H ∝ n²) applied to H = a0 + a1·Q + a2·Q² give:
 *   H(Q, s) = a0·s² + a1·s·Q + a2·Q²
 * s = 1 reproduces the nominal curve.
 * Never returns negative head — physically invalid.
 */
export function evalHQ(coeffs, Q, s = 1) {
	const H = coeffs.a0 * s * s + coeffs.a1 * s * Q + coeffs.a2 * Q * Q;
	return Math.max(0, H);
}