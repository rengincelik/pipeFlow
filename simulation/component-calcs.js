'use strict';

/**
 * COMPONENT CALCULATION FUNCTIONS
 * Her fonksiyon (params, P_in, Q_m3s, fluid) → node result objesi döner.
 * Side-effect yok. State tutmaz. Engine state'ini bilmez.
 *
 * Tüm değerler SI: Pa, m/s, m³/s, kg/m³, Pa·s, mm (çap).
 */

import { GRAVITY, PRV_V_MIN, PRV_K_MAX } from './engine-constants.js';
import { velocity, reynolds, frictionFactor, minorLoss, valveK } from './fluid-mechanics.js';
import { evalHQ } from '../utils/hq-math.js';
import { NodeState } from './engine-constants.js';

// <editor-fold desc="calcPump">
/**
 * Pompa: H-Q eğrisinden head, basınç yükseltme, mil gücü.
 * @param {object} params   — { hq_coeffs, efficiency, diameter_mm }
 * @param {number} P_in     — giriş basıncı (Pa)
 * @param {number} Q_m3s    — debi (m³/s)
 * @param {number} rampF    — ramp faktörü [0–1]
 * @returns {object} node result
 */
export function calcPump(params, P_in, Q_m3s, rampF) {
	const H_actual = evalHQ(params.hq_coeffs, Q_m3s) * rampF;
	const P_out    = P_in + params.fluid.rho * GRAVITY * H_actual;
	const v        = velocity(Q_m3s, params.diameter_mm);
	const eta      = Math.max(0.01, params.efficiency);
	const P_shaft  = (params.fluid.rho * GRAVITY * H_actual * Q_m3s) / eta;

	return {
		P_out,
		D_out_mm: params.diameter_mm,
		dP_major: 0,
		dP_minor: 0,
		v,
		Re:       reynolds(v, params.diameter_mm, params.fluid.rho, params.fluid.mu),
		H_actual,
		P_shaft,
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
 * Redüktör / genleşme: Borda-Carnot.
 * subtype === 'expander' → sudden expansion loss
 * subtype === 'reducer'  → contraction loss
 * @param {object} params  — { d_in_mm, d_out_mm, subtype }
 */
export function calcTransition(params, P_in, Q_m3s, fluid) {
	const D_in  = params.d_in_mm;
	const D_out = params.d_out_mm;
	const v_in  = velocity(Q_m3s, D_in);
	const v_out = velocity(Q_m3s, D_out);

	let dP_minor;
	if (params.subtype === 'expander') {
		// Borda-Carnot sudden expansion
		dP_minor = 0.5 * fluid.rho * Math.pow(v_in - v_out, 2);
	} else {
		// Kontraksiyon
		const ratio = (D_out / D_in) ** 2;
		const K_c   = 0.5 * (1 - ratio);
		dP_minor    = minorLoss(K_c, v_out, fluid.rho);
	}

	const dP_bernoulli = 0.5 * fluid.rho * (v_in * v_in - v_out * v_out);
	const P_out        = P_in + dP_bernoulli - dP_minor;
	const Re           = reynolds(v_in, D_in, fluid.rho, fluid.mu);

	return {
		P_out,
		D_out_mm: D_out,
		dP_major: 0,
		dP_minor,
		v: v_out, v_in, Re,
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
 * P_in > P_set → aktif (throttle). P_in ≤ P_set → tam açık (K=0).
 * @param {object} params     — { diameter_mm, P_set_Pa }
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

	const active = P_in > P_set;
	let K = 0;
	if (K_override !== null) {
		K = K_override;
	} else if (active && v > PRV_V_MIN) {
		K = (P_in - P_set) / (0.5 * fluid.rho * v * v);
	}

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
