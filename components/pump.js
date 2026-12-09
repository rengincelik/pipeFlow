'use strict';

import { ComponentBase, registerComponentType } from './base.js';
import { fitHQCurve, fitNPSHr } from '../utils/hq-math.js';
import { Units }                                from '../data/unit-system.js';
import { validateParams } from './validation.js';

export class PumpComponent extends ComponentBase {

	// <editor-fold desc="CONSTRAINTS">
	static get CONSTRAINTS() {
		return {
			H_shutoff_m: { min: 1,    max: 600,  step: 1,    unit: 'm'   },
			head_m:      { min: 1,    max: 500,  step: 1,    unit: 'm'   },
			Q_nom_lps:   { min: 0.1,  max: 500,  step: 0.1,  unit: 'L/s' },
			Q_max_lps:   { min: 0.1,  max: 500,  step: 0.1,  unit: 'L/s' },
			// Ham değer: 0.0–1.0 (store'da böyle tutulur)
			// renderPropsHTML içinde *100 ile gösterilir, slider 0–100 görünür
			efficiency:  { min: 0.1,  max: 1.0,  step: 0.01, unit: '%'   },
			// Emme tarafı / NPSH
			suction_level_m:  { min: -10, max: 100, step: 0.1, unit: 'm'      },
			suction_tank_bar: { min: -1,  max: 50,  step: 0.1, unit: 'bar(g)' },
			suction_length_m: { min: 0,   max: 1000, step: 0.5, unit: 'm'     },
			suction_K:        { min: 0,   max: 100, step: 0.1, unit: ''       },
			npshr_nom_m:      { min: 0,   max: 50,  step: 0.1, unit: 'm'      },
			npshr_max_m:      { min: 0,   max: 50,  step: 0.1, unit: 'm'      },
		};
	}
	// </editor-fold>

	// <editor-fold desc="constructor">
	constructor() {
		super('pump', 'centrifugal');
		this.name   = 'Centrifugal';
		this._lenPx = 64;
		this._hq_coeffs = null;
		this._hq_dirty  = true;
	}
	// </editor-fold>

	// <editor-fold desc="hq_coeffs">
	_onOverrideChange(key) {
		super._onOverrideChange?.(key);
		if (['H_shutoff_m', 'head_m', 'Q_nom_lps', 'Q_max_lps'].includes(key)) {
			this._hq_dirty = true;
		}
	}

	get hq_coeffs() {
		if (!this._hq_dirty && this._hq_coeffs) return this._hq_coeffs;

		const H_shutoff = this.resolve('H_shutoff_m');
		const Q_nom     = this.resolve('Q_nom_lps') / 1000;
		const H_nom     = this.resolve('head_m');
		const Q_max     = this.resolve('Q_max_lps') / 1000;

		this._hq_coeffs = fitHQCurve(H_shutoff, Q_nom, H_nom, Q_max);
		this._hq_dirty  = false;
		return this._hq_coeffs;
	}
	// </editor-fold>

	// <editor-fold desc="getParams">
	get npshr_coeffs() {
		return fitNPSHr(
			this.resolve('npshr_nom_m'), this.resolve('Q_nom_lps') / 1000,
			this.resolve('npshr_max_m'), this.resolve('Q_max_lps') / 1000,
		);
	}

	getParams() {
		return {
			type:        'pump',
			subtype:     this.subtype,
			hq_coeffs:   this.hq_coeffs,
			efficiency:  this.resolve('efficiency'),   // 0.0–1.0, engine SI'da çalışır
			diameter_mm: this.resolve('diameter_mm'),
			eps_mm:      this.resolve('eps_mm'),
			suction: {
				level_m:  this.resolve('suction_level_m'),
				tank_bar: this.resolve('suction_tank_bar'),
				length_m: this.resolve('suction_length_m'),
				K:        this.resolve('suction_K'),
			},
			npshr:       this.npshr_coeffs,
		};
	}
	// </editor-fold>

	// <editor-fold desc="shapeSpec">
	shapeSpec(layout) {
		const { ix, iy } = layout;
		const len = this._lenPx;
		const mx  = ix + len / 2;
		const R   = 12;

		return {
			itemShape: [
				{ tag: 'line',   cls: 'pump-stem',   x1: ix,     y1: iy, x2: mx - R,   y2: iy },
				{ tag: 'line',   cls: 'pump-stem',   x1: mx + R, y1: iy, x2: ix + len, y2: iy },
				{ tag: 'circle', cls: 'pump-circle', cx: mx, cy: iy, r: R },
			],
			anchors:     [{ type: 'label', x: mx, y: iy }],
			orientation: this.entryDir,
		};
	}
	// </editor-fold>

	// <editor-fold desc="renderPropsHTML">
	renderPropsHTML() {
		const H_shutoff = this.resolve('H_shutoff_m');
		const H_nom     = this.resolve('head_m');
		const Q_nom_lps = this.resolve('Q_nom_lps');
		const Q_max_lps = this.resolve('Q_max_lps');
		// Store: 0.0–1.0 → gösterim: 0–100 (tamsayı)
		const etaPct    = Math.round(this.resolve('efficiency') * 100);

		return [
			`<div class="prop-section-label">H-Q Curve</div>`,

			this.row('Shutoff Head',
				this.input('H_shutoff_m', H_shutoff) +
				this.hint(H_shutoff, v => Units.length(v)), 'm'),

			this.row('Nominal Head',
				this.input('head_m', H_nom) +
				this.hint(H_nom, v => Units.length(v)), 'm'),

			this.row('Nominal Flow',
				this.input('Q_nom_lps', Q_nom_lps), 'L/s'),

			this.row('Max Flow',
				this.input('Q_max_lps', Q_max_lps), 'L/s'),

			// Tutarsız H-Q girişi → motor basit parabol kullanıyor; kullanıcıyı uyar
			this.hq_coeffs.fallback
				? `<div class="prop-hq-warning" style="color:#f0a030;font-size:11px;padding:4px 0">⚠ ${this.hq_coeffs.fallback} — using a simple parabola through shutoff head and max flow.</div>`
				: '',

			// Slider: görüntüde 0–100, data-prop="efficiency", oninput'ta /100 yapılır (main.js)
			// base.js'teki slider() CONSTRAINTS'ten min/max okur — ham değer min:0.1 max:1
			// Bu yüzden slider'a explicit min/max/step veriyoruz: 10–100, step 1
			this.row('Efficiency',
				`<div class="prop-slider-group">
          <input type="range" data-prop="efficiency"
            min="10" max="100" step="1"
            value="${etaPct}">
          <span class="prop-slider-val">${etaPct}%</span>
        </div>`),

			// P3: isRunning instance property'si kaldırıldı — status data-live ile tick'te güncellenir.
			// hud-updater.js'teki _updatePump pump_state'i yazarsa burada görünür.
			// Şu an engine snapshot'ta pumpState string olarak var (STOPPED/RAMPING/RUNNING/OVERLOAD).


			`<div class="prop-section-label">Suction / NPSH</div>`,
			this.row('Liquid level', this.input('suction_level_m', this.resolve('suction_level_m')) +
				this.hint(this.resolve('suction_level_m'), v => Units.length(v)), 'm'),
			`<div class="prop-hint-line" style="font-size:10px;opacity:.6;padding:0 0 4px">+ above pump centreline (flooded), − below (suction lift)</div>`,
			this.row('Tank pressure', this.input('suction_tank_bar', this.resolve('suction_tank_bar')), 'bar(g)'),
			this.row('Suction pipe', this.input('suction_length_m', this.resolve('suction_length_m')) +
				this.hint(this.resolve('suction_length_m'), v => Units.length(v)), 'm'),
			this.row('Suction K', this.input('suction_K', this.resolve('suction_K'))),
			this.row('NPSHr @ Q nom', this.input('npshr_nom_m', this.resolve('npshr_nom_m')), 'm'),
			this.row('NPSHr @ Q max', this.input('npshr_max_m', this.resolve('npshr_max_m')), 'm'),
			this.row('NPSHa',  `<span class="prop-value" data-live="npsh_a">—</span>`),
			this.row('NPSHr',  `<span class="prop-value" data-live="npsh_r">—</span>`),

			`<div class="prop-section-label">Operating Point</div>`,
			this.row('Flow',
				`<span class="prop-value" data-live="op_Q">—</span>`, 'L/s'),
			this.row('Head',
				`<span class="prop-value" data-live="op_H">—</span>`, 'm'),
			this.row('Velocity',
				`<span class="prop-value" data-live="op_v">—</span>`),
			this.row('Shaft Power',
				`<span class="prop-value" data-live="P_shaft">—</span>`, 'kW'),
		].join('');
	}
	// </editor-fold>

	// <editor-fold desc="serialize">
	serialize() {
		return { ...super.serialize() };
	}
	// </editor-fold>
}

registerComponentType('pump', 'centrifugal', () => new PumpComponent());