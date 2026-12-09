'use strict';

import { sanitizeScalar } from '../utils/sanitize.js';
import { EventEmitter }   from '../core/event-emitter.js';
import { SystemConfig }   from './system-config.js';
import { computeLayout }  from '../utils/layout.js';
import { resetIdCounter } from '../components/base.js';

export class PipelineStore extends EventEmitter {
	constructor() {
		super();
		this._components = [];
		this._selectedId  = null;
		SystemConfig.on('change', () => this.emit('components:change'));
	}

	// <editor-fold desc="insert">
	insert(comp, atIndex = this._components.length) {
		const clampedIdx = Math.max(1, atIndex);

		// Aynı nesne iki kez eklenirse (ör. "+ Add"e hızlı çift tıklama, kapanan panelin
		// eski butonu) iki satır aynı id'yi paylaşır: biri hiç çizilmez, düzenlemeler ikisini
		// birden değiştirir.
		if (this._components.includes(comp) || this._components.some(c => c.id === comp.id)) {
			return { success: false, message: 'Component is already in the pipeline' };
		}

		this._components.splice(clampedIdx, 0, comp);
		this._propagateDiameter(clampedIdx);
		this.emit('components:change');
		return { success: true };
	}
	// </editor-fold>

	// <editor-fold desc="_propagateDiameter">
	_propagateDiameter(fromIdx = 1) {
		const comps = this._components;

		for (let i = Math.max(1, fromIdx); i < comps.length; i++) {
			const prev  = comps[i - 1];
			const curr  = comps[i];
			const prevD = prev.outDiameter_mm;

			const isTransition = curr.subtype === 'reducer' || curr.subtype === 'expander';

			if (isTransition) {
				// override() kullan — hook d_out_mm'yi catalog'dan günceller
				// kullanıcı d_out_mm'yi seçtiyse hook dokunmaz (hasUserOverride kontrolü hook içinde)
				curr.override('d_in_mm', prevD, false);
			} else if (!curr.hasUserOverride('diameter_mm')) {
				curr.override('diameter_mm', prevD);
			}
		}
	}
	// </editor-fold>

	// <editor-fold desc="propagateDiameterFrom">
	propagateDiameterFrom(comp) {
		this._propagateDiameter(this._components.indexOf(comp));
	}
	// </editor-fold>

	// <editor-fold desc="remove / clear / select">
	remove(compId) {
		const idx = this._components.findIndex(c => c.id === compId);
		if (idx === -1) return this;
		this._components.splice(idx, 1);
		if (this._selectedId === compId) this._selectedId = null;
		if (this._components.length > 0) {
			this._propagateDiameter(idx);
		}
		this.emit('components:change');
		return this;
	}

	clear() {
		this._components = [];
		this._selectedId  = null;
		this.emit('components:change');
		return this;
	}

	select(compId) {
		this._selectedId = compId;
		this.emit('selection:change', compId);
		return this;
	}

	deselect() { return this.select(null); }
	// </editor-fold>

	// <editor-fold desc="serialize / deserialize">
	serialize() {
		return {
			version: 2,
			systemConfig: SystemConfig.snapshot(),
			components: this._components.map(c => c.serialize()),
		};
	}

	/**
	 * Mevcut projeyi SADECE veri geçerliyse değiştirir. Geçersiz veride hata fırlatır ve
	 * mevcut proje dokunulmadan kalır (çağıran "Import failed" gösterir, kaydetmez).
	 */
	deserialize(data, componentFactory) {
		if (!data || typeof data !== 'object' || Array.isArray(data)) {
			throw new Error('Not a PipeFlow project file');
		}
		const comps = data.components ?? [];
		if (!Array.isArray(comps)) throw new Error('"components" must be an array');
		if (comps.length > 0 && comps[0]?.type !== 'pump') {
			throw new Error('First component must be a pump');
		}

		// Önce yeni bileşenleri ayrı bir listede kur — fabrika bilinmeyen tipte fırlatırsa
		// mevcut proje bozulmaz.
		const built = comps.map((d, i) => {
			if (!d || typeof d !== 'object') throw new Error(`Component #${i + 1} is invalid`);
			const comp = componentFactory(d.type, d.subtype);
			if (!comp) throw new Error(`Unknown component type "${String(d.type)}"`);
			comp.applySerializedData(d);
			return { comp, d };
		});

		// Eski kayıtlarda (userOverrides yok) elle girilen çap bilgisi saklanmıyordu.
		// Bir önceki elemanın çıkış çapından farklı olan çapı kullanıcı ayarı kabul et,
		// yoksa yükleme sonrası çap yayılımı kullanıcının çaplarını sessizce ezer.
		for (let i = 1; i < built.length; i++) {
			const { comp, d } = built[i];
			if (Array.isArray(d.userOverrides)) continue;
			const prevD = built[i - 1].comp.outDiameter_mm;
			const isTransition = comp.subtype === 'reducer' || comp.subtype === 'expander';
			if (isTransition) {
				if (comp.hasOverride('d_out_mm')) comp.override('d_out_mm', comp.getOverride('d_out_mm'), true);
			} else if (comp.hasOverride('diameter_mm') && Math.abs(comp.diameter_mm - prevD) > 0.5) {
				comp.override('diameter_mm', comp.getOverride('diameter_mm'), true);
			}
		}

		this.clear();
		if (data.systemConfig && typeof data.systemConfig === 'object') {
			const known = SystemConfig.snapshot();
			Object.entries(data.systemConfig).forEach(([k, v]) => {
				if (!(k in known)) return;                 // bilinmeyen anahtarları alma
				const safe = sanitizeScalar(v);
				if (safe !== undefined) SystemConfig.set(k, safe);
			});
		}

		built.forEach(({ comp }) => this._components.push(comp));

		this._propagateDiameter(1);

		const maxId = this._components.reduce((m, c) => Math.max(m, c.id), 0);
		resetIdCounter(maxId);

		this.emit('components:change');
		return this;
	}
	// </editor-fold>

	// <editor-fold desc="getWarnings">
	getWarnings() {
		const warnings = [];
		const comps    = this._components;

		for (let i = 0; i < comps.length - 1; i++) {
			const curr = comps[i];
			const next = comps[i + 1];

			const currOut = curr.outDiameter_mm;
			const nextIn  = next.subtype === 'reducer' || next.subtype === 'expander'
				? next.d_in_mm
				: next.diameter_mm;

			if (Math.abs(currOut - nextIn) > 0.5) {
				const hasManual = next.hasUserOverride('diameter_mm') ||
					next._overrides.d_in_mm != null;

				warnings.push({
					atIndex:  i,
					fromComp: curr,
					toComp:   next,
					fromD:    currOut,
					toD:      nextIn,
					manual:   hasManual,
					message:  hasManual
						? `${curr.name || curr.type} (${currOut}mm) → ${next.name || next.type} (${nextIn}mm) — manual override`
						: `Diameter mismatch: ${currOut}mm → ${nextIn}mm`,
				});
			}
		}

		return warnings;
	}
	// </editor-fold>

	// <editor-fold desc="getters">
	get selectedId()   { return this._selectedId; }
	get selectedComp() { return this._components.find(c => c.id === this._selectedId) ?? null; }
	get layout()       { return computeLayout(this._components); }
	get components()   { return [...this._components]; }
	get length()       { return this._components.length; }
	// </editor-fold>
}

export const pipelineStore = new PipelineStore();