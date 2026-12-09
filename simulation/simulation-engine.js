'use strict';

/**
 * SIMULATION ENGINE
 *
 * Orchestration ve state machine. Fizik hesabı yok burada.
 * Her 100ms'de _tick() → resolveOperatingPoint() → diagnostics → onTick(snapshot)
 *
 * Bağımlılıklar:
 *   engine-constants  — sabitler, enum'lar
 *   fluid-mechanics   — (dolaylı, operating-point üzerinden)
 *   operating-point   — resolveOperatingPoint, evaluateSystem
 */

import {
	TICK_MS, PHYS_DT, RAMP_DURATION, DEADHEAD_WARN,
	SysState, PumpState, NodeState,
} from './engine-constants.js';

import { rampFactor }           from './fluid-mechanics.js';
import { resolveOperatingPoint, evaluateSystem } from './operating-point.js';

export { SysState, PumpState, NodeState };   // re-export — main.js import'larını bozmaz

// <editor-fold desc="SimulationEngine">
export class SimulationEngine {
	constructor(pipelineStore, fluid) {
		this._store   = pipelineStore;
		this._fluid   = fluid;

		this._sysState  = SysState.IDLE;
		this._pumpState = PumpState.STOPPED;

		this._t          = 0;
		this._intervalId = null;
		this._deadheadT  = 0;

		this._totalVolume_m3 = 0;
		this._snapshots      = [];
		this._alarms         = [];

		this._Q_operating = 0.001;

		this._onTick        = null;
		this._onAlarm       = null;
		this._onStateChange = null;

		this._diagnosticEngine = null;
	}

	// <editor-fold desc="Public API">
	/** @param {import('../diagnostics/diagnostic-engine.js').DiagnosticEngine} de */
	setDiagnosticEngine(de) { this._diagnosticEngine = de; }

	start() {
		if (this._sysState === SysState.ALARM) this.stop();
		if (this._sysState === SysState.RUNNING) return;

		this._t              = 0;
		this._deadheadT      = 0;
		this._totalVolume_m3 = 0;
		this._snapshots      = [];
		this._alarms         = [];
		this._pumpState      = PumpState.RAMPING;
		this._setSysState(SysState.RUNNING);
		this._intervalId = setInterval(() => this._tick(), TICK_MS);
	}

	stop() {
		if (this._intervalId) {
			clearInterval(this._intervalId);
			this._intervalId = null;
		}
		this._pumpState = PumpState.STOPPED;
		this._setSysState(SysState.IDLE);
	}

	reset() {
		this.stop();
		this._t              = 0;
		this._deadheadT      = 0;
		this._totalVolume_m3 = 0;
		this._snapshots      = [];
		this._alarms         = [];
		this._Q_operating    = 0.001;
	}

	setFluid(fluid) { this._fluid = fluid; }

	setComponentProp(componentId, prop, value) {
		const comp = this._store.components.find(c => c.id === componentId);
		if (comp && typeof comp.override === 'function') comp.override(prop, value, true);
	}

	onTick(fn)        { this._onTick        = fn; return this; }
	onAlarm(fn)       { this._onAlarm       = fn; return this; }
	onStateChange(fn) { this._onStateChange = fn; return this; }

	get sysState()       { return this._sysState; }
	get pumpState()      { return this._pumpState; }
	get elapsedTime()    { return this._t; }
	get totalVolume_m3() { return this._totalVolume_m3; }
	get snapshots()      { return this._snapshots; }
	get lastSnapshot()   { return this._snapshots[this._snapshots.length - 1] ?? null; }
	// </editor-fold>

	// <editor-fold desc="_tick">
	_tick() {
		this._t += PHYS_DT;
		const components = this._store.components;
		if (!components.length) return;

		// Fluid guard
		if (!this._fluid || !isFinite(this._fluid.rho) || this._fluid.rho <= 0) {
			console.warn('[Engine] Invalid fluid — skipping tick:', this._fluid);
			return;
		}

		const pumpComp   = components[0];
		const pumpParams = { ...pumpComp.getSafeParams(), fluid: this._fluid };

		// H-Q guard
		const c = pumpParams.hq_coeffs;
		if (!c || !isFinite(c.a0) || c.a2 >= 0) {
			console.warn('[Engine] Invalid pump H-Q coefficients — skipping tick:', c);
			return;
		}

		const rampF = rampFactor(this._t, RAMP_DURATION);

		if (this._pumpState === PumpState.RAMPING && rampF >= 1.0) {
			this._pumpState = PumpState.RUNNING;
			this._notifyStateChange();
		}

		// Validation warnings — snapshot'a eklenir, simülasyonu durdurmaz
		const validationWarnings = [];
		components.forEach(comp => {
			const p = comp.getSafeParams();
			if (p.__invalid) validationWarnings.push(...(p.__warnings ?? []));
		});

		// Operating point (PRV inner iteration burada değil, resolveOperatingPoint içinde)
		const { Q_op, converged, iterations, nodes: opNodes, isBlocked: opBlocked } =
			resolveOperatingPoint(components, pumpParams, rampF, this._fluid, this._Q_operating);

		let Q_effective;
		let convergenceFailed = false;
		let nodes;
		let isBlocked;

		if (converged) {
			Q_effective       = Q_op;
			this._Q_operating = Q_op;
			nodes             = opNodes;
			isBlocked         = opBlocked;
		} else {
			Q_effective       = 0;
			this._Q_operating = 0.001;
			convergenceFailed = true;
			// Fallback: Q=0 ile sistemi değerlendir (basınç profili görünsün)
			const fallback    = evaluateSystem(components, pumpParams, 0, rampF, this._fluid, {});
			nodes             = fallback.nodes;
			isBlocked         = fallback.isBlocked;
		}

		this._totalVolume_m3 += Q_effective * PHYS_DT;

		const alarms = this._checkAlarms(nodes, isBlocked, Q_effective, convergenceFailed, validationWarnings);

		const snapshot = {
			t:              this._t,
			pumpState:      this._pumpState,
			sysState:       this._sysState,
			Q_m3s:          Q_effective,
			rampFactor:     rampF,
			fluid:          { rho: this._fluid.rho, mu: this._fluid.mu, p_vap: this._fluid.p_vap ?? 0 },
			nodes,
			totalVolume_m3: this._totalVolume_m3,
			alarms,
			_debug: { converged, iterations },
		};

		this._snapshots.push(snapshot);
		if (this._snapshots.length > 600) this._snapshots.shift();

		// Diagnostics önce — onTick'ten önce (CLAUDE.md veri akışı sırası)
		this._diagnosticEngine?.evaluate(snapshot);

		if (this._onTick) this._onTick(snapshot);
	}
	// </editor-fold>

	// <editor-fold desc="_checkAlarms">
	_checkAlarms(nodes, isBlocked, Q_effective, convergenceFailed, validationWarnings = []) {
		const alarms = [];

		validationWarnings.forEach(w => {
			alarms.push({ code: 'VALIDATION_WARNING', level: 'warning', message: w, t: this._t });
		});

		if (convergenceFailed) {
			alarms.push({
				code:    'CONVERGENCE_FAILURE',
				level:   'info',
				message: 'Could not calculate operating point — check if line is closed or pipeline config',
				t:       this._t,
			});
		}

		// Rampa sırasında devir düşük, pompa henüz statik yükü yenemeyebilir: debi 0 olması
		// beklenir (H ∝ n²). Deadhead sayacı sadece pompa nominal devire ulaştıktan sonra işler.
		if (this._pumpState !== PumpState.STOPPED && this._pumpState !== PumpState.RAMPING
			&& Q_effective <= 1e-6) {
			const prvActive = nodes.some(n => n.subtype === 'prv' && n.prvState === 'active');

			if (prvActive) {
				// PRV regüle ediyor — deadhead sayacını sıfırla
				this._deadheadT = 0;
			} else {
				this._deadheadT += PHYS_DT;
				alarms.push({
					code:    'DEADHEAD',
					level:   this._deadheadT > DEADHEAD_WARN ? 'critical' : 'warning',
					message: `Pump in deadhead condition (${this._deadheadT.toFixed(1)}s)`,
					t:       this._t,
				});
				if (this._deadheadT > DEADHEAD_WARN) {
					this._pumpState = PumpState.OVERLOAD;
					this._setSysState(SysState.ALARM);
				}
			}
		} else {
			this._deadheadT = 0;
		}

		nodes.forEach(n => {
			if (n.negativePressure) {
				alarms.push({
					code:    'NEGATIVE_PRESSURE',
					level:   'warning',
					message: `Pressure below vapour pressure at ${n.name || n.type} outlet — cavitation`,
					nodeId:  n.id,
					t:       this._t,
				});
			}
			if (n.type === 'pipe' && n.v > 3.0) {
				alarms.push({
					code:    'HIGH_VELOCITY',
					level:   'info',
					message: `High velocity in ${n.name || n.type}: ${n.v.toFixed(2)} m/s`,
					nodeId:  n.id,
					t:       this._t,
				});
			}
			if (n.subtype === 'prv' && n.prvState === 'active') {
				alarms.push({
					code:    'PRV_ACTIVE',
					level:   'info',
					message: `${n.name || 'PRV'} active — inlet pressure exceeds setpoint`,
					nodeId:  n.id,
					t:       this._t,
				});
			}
		});

		this._alarms = alarms;
		if (alarms.length && this._onAlarm) this._onAlarm(alarms);
		return alarms;
	}
	// </editor-fold>

	// <editor-fold desc="State management">
	_setSysState(state) {
		if (this._sysState === state) return;
		this._sysState = state;
		this._notifyStateChange();
	}

	_notifyStateChange() {
		if (this._onStateChange) this._onStateChange(this._sysState, this._pumpState);
	}
	// </editor-fold>
}
// </editor-fold>
