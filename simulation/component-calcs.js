'use strict';

/**
 * COMPONENT CALCULATION FUNCTIONS
 * Her fonksiyon (params, P_in, Q_m3s, fluid) → node result objesi döner.
 * Side-effect yok. State tutmaz. Engine state'ini bilmez.
 *
 * Tüm değerler SI: Pa, m/s, m³/s, kg/m³, Pa·s, mm (çap).
 */

import { lookupK, areaRatioMatches } from './k-table.js';
import { GRAVITY, PRV_V_MIN, PRV_K_MAX } from './engine-constants.js';
import { velocity, reynolds, frictionFactor, minorLoss, valveK } from './fluid-mechanics.js';
import { evalHQ, evalNPSHr } from '../utils/hq-math.js';
import { NodeState } from './engine-constants.js';

// <editor-fold desc="calcPump">
/**
 * Pompa: emme tarafı, H-Q eğrisinden head, basınç yükseltme, mil gücü, NPSH.
 *
 * Emme tarafı (pompa çapında tek emme hattı):
 *   P_s = P_atm + P_depo(g) + ρ·g·z − ΔP_emme
 *   ΔP_emme = (f·L/D + K)·½ρv²
 * P_s, pompa flanşındaki toplam basınçtır (statik + dinamik). Emme ve basma aynı çapta
 * olduğundan hız yükleri birbirini götürür; motorun geri kalanı bu konvansiyonla çalışır.
 *   NPSHa = (P_s − p_vap) / (ρ·g)
 *   NPSHr = c0·s² + c2·Q²   (katalogdan iki nokta, benzerlik yasaları)
 *
 * @param {object} params   — { hq_coeffs, efficiency, diameter_mm, suction, npshr, eps_mm, fluid }
 * @param {number} P_in     — emme deposu referans basıncı (Pa, mutlak; atmosfer)
 * @param {number} Q_m3s    — debi (m³/s)
 * @param {number} rampF    — ramp faktörü [0–1] = bağıl devir n/n_nom (benzerlik yasaları)
 * @returns {object} node result
 */
export function calcPump(params, P_in, Q_m3s, rampF) {
	const { rho, mu } = params.fluid;
	const p_vap = params.fluid.p_vap ?? 0;
	const D     = params.diameter_mm;
	const v     = velocity(Q_m3s, D);
	const Re    = reynolds(v, D, rho, mu);

	// Emme tarafı
	const s   = params.suction ?? {};
	const z   = s.level_m   ?? 0;
	const Pt  = (s.tank_bar ?? 0) * 1e5;
	const L_s = s.length_m  ?? 0;
	const K_s = s.K         ?? 0;
	const f_s = L_s > 0 ? frictionFactor(Re, params.eps_mm ?? 0.046, D) : 0;
	const dP_suction_major = f_s * (L_s / (D / 1000)) * 0.5 * rho * v * v;
	const dP_suction_minor = minorLoss(K_s, v, rho);
	const P_suction = P_in + Pt + rho * GRAVITY * z - dP_suction_major - dP_suction_minor;

	const H_actual = evalHQ(params.hq_coeffs, Q_m3s, rampF);
	const P_out    = P_suction + rho * GRAVITY * H_actual;
	const eta      = Math.max(0.01, params.efficiency);
	const P_shaft  = (rho * GRAVITY * H_actual * Q_m3s) / eta;

	const NPSHa = (P_suction - p_vap) / (rho * GRAVITY);
	const NPSHr = evalNPSHr(params.npshr, Q_m3s, rampF);

	return {
		P_out,
		P_suction,
		D_out_mm: D,
		dP_major: dP_suction_major,
		dP_minor: dP_suction_minor,
		v,
		Re,
		H_actual,
		P_shaft,
		NPSHa,
		NPSHr,
		nodeState: NodeState.FLOWING,
	};
}
// </editor-fold>

// <editor-fold desc="calcPipe">
/**
 * Boru: Darcy-Weisbach major loss + hidrostatik yükseklik.
 * @param {object} params  — { diameter_mm, eps_mm, length_m, height_m }
 * @param {number} P_in
 * @param {number} Q_m3s
 * @param {object} fluid   — { rho, mu }
 */
export function calcPipe(params, P_in, Q_m3s, fluid) {
	const D  = params.diameter_mm;
	const v  = velocity(Q_m3s, D);
	const Re = reynolds(v, D, fluid.rho, fluid.mu);
	const f  = frictionFactor(Re, params.eps_mm, D);
	const L  = params.length_m;
	const h  = params.height_m ?? 0;

	const dP_major   = f * (L / (D / 1000)) * 0.5 * fluid.rho * v * v;
	const dP_gravity = fluid.rho * GRAVITY * h;
	const P_out      = P_in - dP_major - dP_gravity;

	return {
		P_out,
		D_out_mm: D,
		dP_major,
		dP_minor: 0,
		v, Re, f,
		negativePressure: P_out < 0,
		nodeState: NodeState.FLOWING,
	};
}
// </editor-fold>

// <editor-fold desc="calcElbow">
/**
 * Dirsek: Crane TP-410 K faktörü ile minor loss.
 * @param {object} params  — { diameter_mm, K }
 */
export function calcElbow(params, P_in, Q_m3s, fluid) {
	const D_mm = params.diameter_mm;
	const v    = velocity(Q_m3s, D_mm);
	const dP   = minorLoss(params.K, v, fluid.rho);
	const P_out = P_in - dP;

	return {
		P_out,
		D_out_mm: D_mm,
		dP_major: 0,
		dP_minor: dP,
		v,
		Re: reynolds(v, D_mm, fluid.rho, fluid.mu),
		K:  params.K,
		nodeState: NodeState.FLOWING,
	};
}
// </editor-fold>

// <editor-fold desc="calcTransition">
/**
 * Redüktör / genişletici: Crane TP-410 konik geçiş korelasyonları.
 * β = d_küçük / d_büyük, θ = toplam koni açısı. K küçük çaptaki hıza göre.
 *   Genişleme  θ ≤ 45°: K = 2.6·sin(θ/2)·(1−β²)²     θ > 45°: K = (1−β²)²  (Borda-Carnot)
 *   Daralma    θ ≤ 45°: K = 0.8·sin(θ/2)·(1−β²)      θ > 45°: K = 0.5·(1−β²)·√sin(θ/2)
 * θ = 180° ani geçişe karşılık gelir.
 * @param {object} params  — { d_in_mm, d_out_mm, subtype, cone_angle_deg }
 */
export function calcTransition(params, P_in, Q_m3s, fluid) {
	const D_in  = params.d_in_mm;
	const D_out = params.d_out_mm;
	const v_in  = velocity(Q_m3s, D_in);
	const v_out = velocity(Q_m3s, D_out);

	const theta_deg = Math.min(180, Math.max(1, params.cone_angle_deg ?? 180));
	const sinHalf   = Math.sin((theta_deg * Math.PI / 180) / 2);
	const d_small   = Math.min(D_in, D_out);
	const d_large   = Math.max(D_in, D_out);
	const b2        = (d_small / d_large) ** 2;           // β²
	const v_small   = Math.max(v_in, v_out);

	let K;
	if (D_out >= D_in) {
		// Genişleme
		K = theta_deg <= 45 ? 2.6 * sinHalf * (1 - b2) ** 2 : (1 - b2) ** 2;
	} else {
		// Daralma
		K = theta_deg <= 45 ? 0.8 * sinHalf * (1 - b2) : 0.5 * (1 - b2) * Math.sqrt(sinHalf);
	}

	// Öncelik: elle girilen K > CFD tablosu (yalnızca ani genişleme) > formül.
	let K_source = 'formula';
	if (params.K_manual != null) {
		K = params.K_manual;
		K_source = 'manual';
	} else if (params.k_table && D_out > D_in && theta_deg > 45
			&& areaRatioMatches(params.k_table, D_in, D_out)) {
		const tabled = lookupK(params.k_table, reynolds(v_in, D_in, fluid.rho, fluid.mu));
		if (tabled !== null) {
			K = tabled;
			K_source = 'cfd-table';
		}
	}
	const dP_minor = minorLoss(K, v_small, fluid.rho);

	const dP_bernoulli = 0.5 * fluid.rho * (v_in * v_in - v_out * v_out);
	const P_out        = P_in + dP_bernoulli - dP_minor;
	const Re           = reynolds(v_in, D_in, fluid.rho, fluid.mu);

	return {
		P_out,
		D_out_mm: D_out,
		dP_major: 0,
		dP_minor,
		v: v_out, v_in, Re, K, K_source,
		negativePressure: P_out < 0,
		nodeState: NodeState.FLOWING,
	};
}
// </editor-fold>

// <editor-fold desc="calcValve">
/**
 * Vana: tabular K interpolasyonu (Crane TP-410 / ISA-75.01).
 * opening === 0 → BLOCKED (P_out = P_in, v = 0).
 * @param {object} params  — { diameter_mm, subtype, opening, K_table? }
 */
export function calcValve(params, P_in, Q_m3s, fluid) {
	const D       = params.diameter_mm;
	const v       = velocity(Q_m3s, D);
	const Re      = reynolds(v, D, fluid.rho, fluid.mu);
	const K       = valveK(params.subtype, params.opening, params.K_table);
	const dP      = minorLoss(K, v, fluid.rho);
	const blocked = params.opening <= 0;
	const P_out   = blocked ? P_in : (P_in - dP);

	return {
		P_out,
		D_out_mm: D,
		dP_major: 0,
		dP_minor: dP,
		v:        blocked ? 0 : v,
		Re, K,
		opening:  params.opening,
		negativePressure: !blocked && P_out < 0,
		nodeState: blocked ? NodeState.BLOCKED : NodeState.FLOWING,
	};
}
// </editor-fold>

// <editor-fold desc="calcPRV">
/**
 * Basınç ayar valfi (PRV): iteratif K modeli.
 * K_override = null → calcPRV kendi K'sını hesaplar (ilk pass).
 * K_override = sayı → operating-point iterasyonundan gelir.
 *
 * Gerekli K = (P_in − P_set) / (½ρv²). Valf tam açıkken bile gövde kaybı vardır (K_open),
 * bu yüzden K = max(K_gerekli, K_open). K_gerekli > K_open → aktif (kısıyor).
 * @param {object} params     — { diameter_mm, P_set_Pa, K_open }
 * @param {number} P_in
 * @param {number} Q_m3s
 * @param {object} fluid
 * @param {number|null} K_override
 */
export function calcPRV(params, P_in, Q_m3s, fluid, K_override = null) {
	const D     = params.diameter_mm;
	const v     = velocity(Q_m3s, D);
	const Re    = reynolds(v, D, fluid.rho, fluid.mu);
	const P_set = params.P_set_Pa;

	const K_open = params.K_open ?? 0;
	let K;
	if (K_override !== null) {
		K = Math.max(K_override, K_open);
	} else if (P_in > P_set && v > PRV_V_MIN) {
		K = Math.max((P_in - P_set) / (0.5 * fluid.rho * v * v), K_open);
	} else {
		K = K_open;
	}
	const active = P_in > P_set && K > K_open * (1 + 1e-6) + 1e-9;

	const dP_prv = 0.5 * fluid.rho * v * v * K;
	const P_out  = Math.max(0, P_in - dP_prv);

	return {
		P_out,
		D_out_mm:         D,
		dP_major:         0,
		dP_minor:         dP_prv,
		v, Re, K,
		prvState:         active ? 'active' : 'inactive',
		negativePressure: P_out < 0,
		nodeState:        NodeState.FLOWING,
	};
}
// </editor-fold>
