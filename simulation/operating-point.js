'use strict';

/**
 * OPERATING POINT SOLVER
 *
 * evaluateSystem   — verilen Q'da tüm node'ları hesaplar (tek geçiş)
 * findOperatingPoint — bisection ile P_final = P_ATM koşulunu çözer
 * resolveOperatingPoint — PRV inner iteration + son hesap (engine._tick'ten çağrılır)
 *
 * Engine state'ini bilmez. Sadece component listesi + fluid alır.
 */

import {
	P_ATM,
	MAX_ITER_OP, OP_TOL,
	MAX_PRV_ITER, PRV_TOL, PRV_K_MAX, PRV_V_MIN,
	NodeState,
} from './engine-constants.js';

import {
	calcPump,
	calcPipe,
	calcElbow,
	calcTransition,
	calcValve,
	calcPRV,
} from './component-calcs.js';

// <editor-fold desc="evaluateSystem">
/**
 * Verilen Q debisinde tüm componentları zincir halinde hesaplar.
 * Blocked valve sonrası elemanlar DRY state'e geçer.
 *
 * @param {Array}  components   PipelineStore.components
 * @param {object} pumpParams   pump.getSafeParams() + { fluid }
 * @param {number} Q_m3s        Debi (m³/s)
 * @param {number} rampF        Ramp faktörü [0–1]
 * @param {object} fluid        { rho, mu }
 * @param {object} prvOverrides { [compId]: K } — PRV iteration'dan gelir
 * @returns {{ P_final, nodes, isBlocked }}
 */
export function evaluateSystem(components, pumpParams, Q_m3s, rampF, fluid, prvOverrides = {}) {
	const nodes = [];
	let P_current = P_ATM;
	let D_current = pumpParams.diameter_mm;
	let isBlocked = false;

	for (let i = 0; i < components.length; i++) {
		const comp   = components[i];
		const params = { ...comp.getSafeParams(), fluid };
		const P_node_in = P_current;
		let result;

		// Geçiş elemanı olmadan çap değişiyorsa (kullanıcı çapı elle değiştirdi) bağlantı
		// noktasında ani genişleme/daralma vardır: kaybı ve hız değişimini (Bernoulli) uygula.
		let dP_junction = 0;
		const D_in_comp = comp.type === 'transition' ? params.d_in_mm : params.diameter_mm;
		if (!isBlocked && i > 0 && Q_m3s > 0 && D_current > 0 && D_in_comp > 0
			&& Math.abs(D_in_comp - D_current) > 0.5) {
			const j = calcTransition(
				{ d_in_mm: D_current, d_out_mm: D_in_comp, cone_angle_deg: 180 },
				P_current, Q_m3s, fluid,
			);
			dP_junction = j.dP_minor;
			P_current   = j.P_out;
		}

		if (isBlocked) {
			result = {
				P_out: P_current, D_out_mm: D_current,
				dP_major: 0, dP_minor: 0, v: 0, Re: 0,
				negativePressure: false,
				nodeState: NodeState.DRY,
			};
		} else {
			switch (comp.type) {
				case 'pump':
					result = calcPump(params, P_current, Q_m3s, rampF);
					break;
				case 'pipe':
					result = calcPipe(params, P_current, Q_m3s, fluid);
					break;
				case 'elbow':
					result = calcElbow(params, P_current, Q_m3s, fluid);
					break;
				case 'transition':
					result = calcTransition(params, P_current, Q_m3s, fluid);
					break;
				case 'valve':
					if (params.subtype === 'prv') {
						const K_override = Object.prototype.hasOwnProperty.call(prvOverrides, comp.id)
							? prvOverrides[comp.id]
							: null;
						result = calcPRV(params, P_current, Q_m3s, fluid, K_override);
					} else {
						result = calcValve(params, P_current, Q_m3s, fluid);
						if (result.nodeState === NodeState.BLOCKED) isBlocked = true;
					}
					break;
				default:
					result = {
						P_out: P_current, D_out_mm: D_current,
						dP_major: 0, dP_minor: 0, v: 0, Re: 0,
						negativePressure: false,
						nodeState: NodeState.FLOWING,
					};
			}
		}

		nodes.push({
			id:               comp.id,
			type:             comp.type,
			subtype:          comp.subtype,
			name:             comp.name,
			// Pompada P_in = flanştaki emme basıncı (depo + statik − emme kayıpları)
			P_in:             result.P_suction ?? P_node_in,
			P_out:            result.P_out,
			dP_major:         result.dP_major  ?? 0,
			dP_minor:         (result.dP_minor ?? 0) + dP_junction,
			dP_junction,
			dP_total:         (result.dP_major ?? 0) + (result.dP_minor ?? 0) + dP_junction,
			v:                result.v,
			Re:               result.Re,
			f:                result.f,
			K:                result.K,
			K_source:         result.K_source,
			opening:          result.opening,
			H_actual:         result.H_actual,
			P_shaft:          result.P_shaft,
			NPSHa:            result.NPSHa,
			NPSHr:            result.NPSHr,
			prvState:         result.prvState,
			nodeState:        result.nodeState,
			// Kavitasyon: çıkış basıncı akışkanın buhar basıncının altına düştü mü (mutlak)
			negativePressure: !isBlocked && result.nodeState !== NodeState.DRY
				&& Math.min(result.P_out, result.P_suction ?? Infinity) < (fluid.p_vap ?? 0),
			P_set_Pa:         comp.type === 'valve' && comp.subtype === 'prv' ? params.P_set_Pa : undefined,
		});

		P_current = result.P_out;
		D_current = result.D_out_mm;
	}

	return { P_final: P_current, nodes, isBlocked };
}
// </editor-fold>

// <editor-fold desc="findOperatingPoint">
/**
 * Bisection ile P_final(Q) = P_ATM koşulunu çözer.
 * Q aralığı: [1e-6, max(Q_max*1.1, Q_prev*2, 0.01)]
 *
 * @param {Array}  components
 * @param {object} pumpParams
 * @param {number} rampF
 * @param {object} fluid
 * @param {number} Q_prev       Önceki tick'teki Q (başlangıç tahmini için)
 * @param {object} prvOverrides
 * @returns {{ Q_op, converged, iterations, nodes, isBlocked }}
 */
export function findOperatingPoint(components, pumpParams, rampF, fluid, Q_prev, prvOverrides = {}) {
	// H(Q) = a0 + a1·Q + a2·Q² = 0 denkleminin pozitif kökü (a2 < 0)
	const c = pumpParams.hq_coeffs;
	const a2 = c?.a2 || -1e-6;
	const Q_max = c
		? (-(c.a1 ?? 0) - Math.sqrt(Math.max(0, (c.a1 ?? 0) ** 2 - 4 * a2 * c.a0))) / (2 * a2)
		: (pumpParams.Q_nom ?? 0.01) * 2;

	let Q_lo = 1e-6;
	let Q_hi = Math.max(Q_max * 1.1, Q_prev * 2, 0.01);

	const F = (Q) => {
		const { P_final } = evaluateSystem(components, pumpParams, Q, rampF, fluid, prvOverrides);
		return P_final - P_ATM;
	};

	const F_lo = F(Q_lo);
	const F_hi = F(Q_hi);

	if (F_lo * F_hi > 0) {
		return { Q_op: Q_prev, converged: false, iterations: 0, nodes: null, isBlocked: false };
	}

	let Q_mid = Q_lo;
	let iter  = 0;

	for (iter = 0; iter < MAX_ITER_OP; iter++) {
		Q_mid = (Q_lo + Q_hi) / 2;
		const F_mid = F(Q_mid);
		if (Math.abs(Q_hi - Q_lo) < OP_TOL) break;
		if (F_lo * F_mid <= 0) Q_hi = Q_mid;
		else                   Q_lo = Q_mid;
	}

	const converged            = Math.abs(Q_hi - Q_lo) < OP_TOL * 10;
	const { nodes, isBlocked } = evaluateSystem(components, pumpParams, Q_mid, rampF, fluid, prvOverrides);

	return { Q_op: Q_mid, converged, iterations: iter, nodes, isBlocked };
}
// </editor-fold>

// <editor-fold desc="resolveOperatingPoint">
/**
 * PRV inner iteration + son operating point hesabı.
 * Engine._tick() sadece bunu çağırır.
 *
 * Algoritma:
 *   1. Pipeline'da PRV var mı bak.
 *   2. Varsa: iteratif K güncellemesi (max MAX_PRV_ITER).
 *      Her iterasyonda yeni Q bul → PRV K'larını güncelle → dQ ve dK kontrol.
 *   3. PRV yoksa direkt findOperatingPoint.
 *   4. Sonuç: { Q_op, converged, iterations, nodes, isBlocked }
 *
 * @param {Array}  components
 * @param {object} pumpParams   — { hq_coeffs, efficiency, diameter_mm, fluid }
 * @param {number} rampF
 * @param {object} fluid        — { rho, mu }
 * @param {number} Q_prev
 * @returns {{ Q_op, converged, iterations, nodes, isBlocked }}
 */
export function resolveOperatingPoint(components, pumpParams, rampF, fluid, Q_prev) {
	const prvComps = components.filter(c => c.type === 'valve' && c.subtype === 'prv');

	let prvOverrides = {};
	let Q_iter       = Q_prev;

	// <editor-fold desc="PRV inner iteration">
	if (prvComps.length > 0) {
		for (let iter = 0; iter < MAX_PRV_ITER; iter++) {
			const { Q_op, nodes: iterNodes } = findOperatingPoint(
				components, pumpParams, rampF, fluid, Q_iter, prvOverrides
			);

			if (!iterNodes) break;

			let maxDeltaK = 0;

			for (const prv of prvComps) {
				const node  = iterNodes.find(n => n.id === prv.id);
				const P_in  = node?.P_in  ?? 0;
				const prvP  = prv.getParams();
				const P_set = prvP.P_set_Pa;
				const K_open = prvP.K_open ?? 0;
				const v     = node?.v     ?? 0;
				const rho   = fluid.rho;

				const dP_excess = P_in - P_set;
				let K_new = K_open;
				if (dP_excess > 0 && v > PRV_V_MIN) {
					K_new = Math.min(Math.max(dP_excess / (0.5 * rho * v * v), K_open), PRV_K_MAX);
				}

				const K_old           = prvOverrides[prv.id] ?? 0;
				maxDeltaK             = Math.max(maxDeltaK, Math.abs(K_new - K_old));
				prvOverrides[prv.id]  = K_new;
			}

			const dQ = Math.abs(Q_op - Q_iter);
			Q_iter   = Q_op;

			if (dQ < PRV_TOL && maxDeltaK < 1.0) break;
		}
	}
	// </editor-fold>

	// Son çözüm — PRV override'larıyla
	return findOperatingPoint(components, pumpParams, rampF, fluid, Q_iter, prvOverrides);
}
// </editor-fold>
