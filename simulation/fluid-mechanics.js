'use strict';

import { MAX_ITER_CW, CW_TOL } from './engine-constants.js';

// <editor-fold desc="Pipe flow">
const RE_LAM  = 2300;
const RE_TURB = 4000;

/**
 * Darcy sürtünme faktörü.
 *   Re < 2300         → laminar, 64/Re
 *   2300 ≤ Re < 4000  → geçiş bölgesi: laminar(2300) ile Colebrook(4000) arasında
 *                       lineer interpolasyon (f(Re) sürekli kalır, bisection sıçramaz)
 *   Re ≥ 4000         → Colebrook-White (sabit nokta iterasyonu)
 * @param {number} Re   Reynolds sayısı
 * @param {number} eps  Pürüzlülük (mm) — roughness
 * @param {number} D    Çap (mm)
 * @returns {number} Darcy friction factor f
 */
export function frictionFactor(Re, eps, D) {
	if (Re < 1e-9) return 0;
	if (Re < RE_LAM) return 64 / Re;
	if (Re < RE_TURB) {
		const f_lam  = 64 / RE_LAM;
		const f_turb = colebrook(RE_TURB, eps, D);
		return f_lam + (Re - RE_LAM) / (RE_TURB - RE_LAM) * (f_turb - f_lam);
	}
	return colebrook(Re, eps, D);
}

function colebrook(Re, eps, D) {
	const r = (eps / D) / 3.7;
	let f = 0.02;
	for (let i = 0; i < MAX_ITER_CW; i++) {
		const f_new = 1 / Math.pow(-2 * Math.log10(r + 2.51 / (Re * Math.sqrt(f))), 2);
		if (Math.abs(f_new - f) < CW_TOL) return f_new;
		f = f_new;
	}
	return f;
}

/**
 * Tam türbülanslı sürtünme faktörü f_t (von Kármán, Crane TP-410):
 *   f_t = 0.25 / [log10(3.7·D/ε)]²
 * Crane K = f_t·(L/D)_eq tabloları ticari çelik içindir; bu yüzden ε alttan 0.045 mm ile sınırlı.
 */
export function frictionFactorFullyRough(D_mm, eps_mm = 0.045) {
	if (!(D_mm > 0)) return 0;
	const eps_eff = Math.max(eps_mm ?? 0.045, 0.045);
	return 0.25 / Math.pow(Math.log10((3.7 * D_mm) / eps_eff), 2);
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
