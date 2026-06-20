'use strict';

// <editor-fold desc="Physics constants">
export const GRAVITY        = 9.81;
export const P_ATM          = 101325;
// </editor-fold>

// <editor-fold desc="Tick / timing">
export const TICK_MS        = 100;
export const PHYS_DT        = 0.1;
export const RAMP_DURATION  = 2.0;
// </editor-fold>

// <editor-fold desc="Colebrook-White iteration">
export const MAX_ITER_CW    = 50;
export const CW_TOL         = 1e-8;
// </editor-fold>

// <editor-fold desc="Operating point bisection">
export const MAX_ITER_OP    = 50;
export const OP_TOL         = 1e-6;
// </editor-fold>

// <editor-fold desc="PRV inner iteration">
export const MAX_PRV_ITER   = 6;
export const PRV_TOL        = 1e-4;   // m³/s
export const PRV_K_MAX      = 1000;
export const PRV_V_MIN      = 0.01;   // sıfır bölme koruması
// </editor-fold>

// <editor-fold desc="Alarm thresholds">
export const DEADHEAD_WARN  = 5.0;    // saniye
// </editor-fold>

// <editor-fold desc="State enums">
export const SysState = Object.freeze({
	IDLE:    'idle',
	RUNNING: 'running',
	ALARM:   'alarm',
});

export const PumpState = Object.freeze({
	STOPPED:  'stopped',
	RAMPING:  'ramping',
	RUNNING:  'running',
	OVERLOAD: 'overload',
});

export const NodeState = Object.freeze({
	DRY:     'dry',
	FILLING: 'filling',
	FLOWING: 'flowing',
	BLOCKED: 'blocked',
});
// </editor-fold>
