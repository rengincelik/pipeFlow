'use strict';

import { SystemConfig } from '../state/system-config.js';
import { ComponentBase, registerComponentType } from './base.js';
import { Units } from '../data/unit-system.js';
import { TRANSITION_PAIRS, EXPANDER_PAIRS } from '../data/catalogs.js';
import { parseKTable, areaRatioMatches } from '../simulation/k-table.js';

const FIT_W = 20;
const HALF  = 9;
const TAPER = 4;

const DEFAULT_D_IN_REDUCER  = TRANSITION_PAIRS[4].d_in;
const DEFAULT_D_OUT_REDUCER = TRANSITION_PAIRS[4].d_out;
const DEFAULT_CONE_ANGLE    = 10;

export class TransitionComponent extends ComponentBase {

	// <editor-fold desc="CONSTRAINTS">
	static get CONSTRAINTS() {
		return {
			cone_angle_deg: { min: 3, max: 60, step: 1, unit: '°' },
			K_manual:       { min: 0, step: 0.01 },
		};
	}
	// </editor-fold>

	// <editor-fold desc="constructor">
	constructor(subtype = 'reducer') {
		super('transition', subtype);
		this.isReducer = subtype === 'reducer';
		this.name      = this.isReducer ? 'Reducer' : 'Expander';
		this._lenPx    = FIT_W;
		this.kTable    = null;   // CFD çözücüsünden içe aktarılan K(Re)

		// OverrideMixin, override() metodunu instance'a kopyalıyor (super içinde),
		// bu yüzden sınıfta tanımlı bir override() hiç çağrılmaz. Instance'ı sarıyoruz.
		const baseOverride = this.override;
		this.override = (key, val, isUser) => {
			baseOverride.call(this, key, val, isUser);
			// d_in değişince, kullanıcı d_out seçmediyse katalogdan uyumlu olanı al.
			if (key === 'd_in_mm' && !isUser && !this.hasUserOverride('d_out_mm')) {
				const pairs = (this.isReducer ? TRANSITION_PAIRS : EXPANDER_PAIRS)
					.filter(p => p.d_in === val);
				if (pairs.length > 0 && !pairs.some(p => p.d_out === this._overrides.d_out_mm)) {
					baseOverride.call(this, 'd_out_mm', pairs[0].d_out, false);
				}
			}
			return this;
		};

		if (this.isReducer) {
			this.override('d_in_mm',  DEFAULT_D_IN_REDUCER);
			this.override('d_out_mm', DEFAULT_D_OUT_REDUCER);
		} else {
			this.override('d_in_mm',  DEFAULT_D_OUT_REDUCER);
			this.override('d_out_mm', DEFAULT_D_IN_REDUCER);
		}
		this.override('cone_angle_deg', DEFAULT_CONE_ANGLE, false);
	}
	// </editor-fold>

	// <editor-fold desc="getters">
	get d_in_mm()        { return this._overrides.d_in_mm; }
	get d_out_mm()       { return this._overrides.d_out_mm; }
	get outDiameter_mm() { return this.d_out_mm; }

	get cone_angle_deg() {
		return this.resolve('cone_angle_deg')
			?? SystemConfig.get('cone_angle_deg')
			?? DEFAULT_CONE_ANGLE;
	}

	get length_m() {
		const dIn  = this.d_in_mm  / 1000;
		const dOut = this.d_out_mm / 1000;
		if (dIn === dOut) return 0;
		const theta = this.cone_angle_deg * Math.PI / 180;
		return Math.abs(dIn - dOut) / (2 * Math.tan(theta / 2));
	}
	// </editor-fold>

	// <editor-fold desc="getParams">
	getParams() {
		return {
			type:           'transition',
			subtype:        this.subtype,
			d_in_mm:        this.d_in_mm,
			d_out_mm:       this.d_out_mm,
			cone_angle_deg: this.cone_angle_deg,
			K_manual:       this.getOverride('K_manual'),
			k_table:        this.kTable,
		};
	}
	// </editor-fold>

	// <editor-fold desc="shapeSpec">
	shapeSpec(layout) {
		const { ix, iy } = layout;
		const mx   = ix + FIT_W / 2;
		const wIn  = this.isReducer ? HALF : HALF - TAPER;
		const wOut = this.isReducer ? HALF - TAPER : HALF;
		const cls  = `transition-body ${this.isReducer ? 'pipe-reducer' : 'pipe-expander'}`;

		return {
			itemShape: [
				{
					tag:    'polygon',
					cls:    cls,
					points: `${ix},${iy - wIn} ${ix + FIT_W},${iy - wOut} ${ix + FIT_W},${iy + wOut} ${ix},${iy + wIn}`,
				},
			],
			anchors:     [{ type: 'label', x: mx, y: iy }],
			orientation: this.entryDir,
		};
	}
	// </editor-fold>

	// <editor-fold desc="renderPropsHTML">
	renderPropsHTML() {
		const allPairs = this.isReducer ? TRANSITION_PAIRS : EXPANDER_PAIRS;
		const pairs    = allPairs.filter(p => p.d_in === this.d_in_mm);

		const curVal = `${this.d_in_mm}|${this.d_out_mm}`;
		const opts   = pairs.map(p => {
			const val = `${p.d_in}|${p.d_out}`;
			return `<option value="${val}" ${val === curVal ? 'selected' : ''}>${p.label}</option>`;
		}).join('');

		const angle = this.cone_angle_deg;
		const len   = this.length_m;

		return [
			this.row('Fitting',
				`<select class="prop-selection" data-prop="transition_pair">${opts}</select>`),

			this.row('D in',
				this.dimValue(`${this.d_in_mm} mm`) +
				this.hint(this.d_in_mm, v => Units.diameter(v))),

			this.row('D out',
				this.dimValue(`${this.d_out_mm} mm`) +
				this.hint(this.d_out_mm, v => Units.diameter(v))),

			this.row('Cone Angle',
				this.input('cone_angle_deg', angle) +
				this.slider('cone_angle_deg', angle), '°'),

			this.row('Length',
				this.dimValue(`${len.toFixed(3)} m`) +
				this.hint(len, v => Units.length(v)), 'm'),

			// Boş = formülden hesapla. K küçük çaptaki hıza göredir.
			this.row('K override',
				this.input('K_manual', this.getOverride('K_manual') ?? '')),

			this.isReducer ? '' : this._kTableHTML(),
		].join('');
	}
	// </editor-fold>

	// <editor-fold desc="kTable">
	_kTableHTML() {
		const sigma = (this.d_in_mm / this.d_out_mm) ** 2;
		const t     = this.kTable;
		let status  = `none — run step_k --area-ratio ${sigma.toFixed(3)}`;
		if (sigma >= 1) {
			status = 'D out must be larger than D in';
		} else if (t) {
			const range = `Re ${t.points[0].re}–${t.points[t.points.length - 1].re}`;
			if (!areaRatioMatches(t, this.d_in_mm, this.d_out_mm)) status = `ignored: area ratio ${t.areaRatio.toFixed(3)} ≠ ${sigma.toFixed(3)}`;
			else if (this.cone_angle_deg <= 45)                    status = 'ignored: cone angle must be above 45°';
			else                                                   status = `${range}, formula outside`;
		}
		return this.row('CFD table', this.dimValue(status)) +
			this.row('',
				'<button type="button" class="prop-selection" data-action="import-k">Import K table</button>' +
				(t ? '<button type="button" class="prop-selection" data-action="clear-k">Clear</button>' : ''));
	}
	// </editor-fold>

	// <editor-fold desc="serialize">
	serialize() {
		return {
			...super.serialize(),
			d_in_mm:        this.d_in_mm,
			d_out_mm:       this.d_out_mm,
			cone_angle_deg: this.cone_angle_deg,
			...(this.kTable ? { k_table: this.kTable } : {}),
		};
	}

	applySerializedData(data) {
		super.applySerializedData(data);
		this.kTable = data.k_table == null ? null : parseKTable(data.k_table);
		return this;
	}
	// </editor-fold>
}

registerComponentType('transition', 'reducer',  () => new TransitionComponent('reducer'));
registerComponentType('transition', 'expander', () => new TransitionComponent('expander'));