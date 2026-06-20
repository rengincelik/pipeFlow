'use strict';

import { MAX_ITER_CW, CW_TOL } from './engine-constants.js';

// <editor-fold desc="Pipe flow">
/**
 * Colebrook-White iterasyonu (Newton). Re < 2300 → laminar (64/Re).
 * @param {number} Re   Reynolds sayısı
 * @param {number} eps  Pürüzlülük (mm) — roughness
 * @param {number} D    Çap (mm)
 * @returns {number} Darcy friction factor f
 */
export function frictionFactor(Re, eps, D) {
	if (Re < 1e-9) return 0;
	if (Re < 2300)  return 64 / Re;
	const r = (eps / D) / 3.7;
	let f = 0.02;
	for (let i = 0; i < MAX_ITER_CW; i++) {
		const f_new = 1 / Math.pow(-2 * Math.log10(r + 2.51 / (Re * Math.sqrt(f))), 2);
		if (Math.abs(f_new - f) < CW_TOL) return f_new;
		f = f_new;
	}
	return f;
}
// </editor-fold>

// <editor-fold desc="Geometry helpers">
/**
 * Kesit alanı (m²) — D_mm cinsinden çap.
 */
export function area(D_mm) {
	const D = D_mm / 1000;
	return (Math.PI * D * D) / 4;
}

/**
 * Ortalama akış hızı (m/s).
 */
export function velocity(Q_m3s, D_mm) {
	const A = area(D_mm);
	return A > 0 ? Q_m3s / A : 0;
}
// </editor-fold>

// <editor-fold desc="Dimensionless numbers">
/**
 * Reynolds sayısı — Re = ρ·v·D / μ
 * @param {number} v    Hız (m/s)
 * @param {number} D_mm Çap (mm)
 * @param {number} rho  Yoğunluk (kg/m³)
 * @param {number} mu   Dinamik viskozite (Pa·s)
 */
export function reynolds(v, D_mm, rho, mu) {
	return mu > 0 ? (rho * v * (D_mm / 1000)) / mu : 0;
}
// </editor-fold>

// <editor-fold desc="Pressure loss helpers">
/**
 * Minor kayıp: ΔP = K · ½ρv² (Borda-Carnot)
 */
export function minorLoss(K, v, rho) {
	return K * 0.5 * rho * v * v;
}
// </editor-fold>

// <editor-fold desc="Pump ramp">
/**
 * Smooth-step ramp faktörü [0 → 1] — pompa yumuşak başlatma.
 * f(x) = 3x² − 2x³,  x = t / rampDuration
 */
export function rampFactor(t, rampDuration) {
	if (t >= rampDuration) return 1.0;
	const x = t / rampDuration;
	return x * x * (3 - 2 * x);
}
// </editor-fold>

// <editor-fold desc="Valve K">
/**
 * Vana direnç katsayısı K — tabular interpolasyon (Crane TP-410 / ISA-75.01).
 * opening [0.0–1.0] veya [0–100] — her ikisi de kabul edilir.
 * @param {string}  subtype  gate | globe | butterfly | ball | check
 * @param {number}  opening  0.0–1.0 (veya 0–100, normalize edilir)
 * @param {Array}   K_table  [{ opening, K }, ...] — opsiyonel
 */
export function valveK(subtype, opening, K_table) {
	if (opening > 1) opening = opening / 100;
	if (opening <= 0) return 1e9;

	if (K_table && K_table.length >= 2) {
		const sorted = [...K_table].sort((a, b) => a.opening - b.opening);
		if (opening <= sorted[0].opening)                      return sorted[0].K;
		if (opening >= sorted[sorted.length - 1].opening)     return sorted[sorted.length - 1].K;
		for (let i = 0; i < sorted.length - 1; i++) {
			const lo = sorted[i], hi = sorted[i + 1];
			if (opening >= lo.opening && opening <= hi.opening) {
				const t = (opening - lo.opening) / (hi.opening - lo.opening);
				return lo.K + t * (hi.K - lo.K);
			}
		}
	}

	// Tablo yoksa basit fallback
	const fallback = { gate: 0.2, globe: 10, butterfly: 0.3, ball: 0.05 };
	const baseK = fallback[subtype] ?? 1.0;
	return baseK * Math.pow(10, 2 * (1 - opening));
}
// </editor-fold>
