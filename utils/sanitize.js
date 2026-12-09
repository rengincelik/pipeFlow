'use strict';

/**
 * Güvenli olmayan girdiler (içe aktarılan JSON, localStorage) için yardımcılar.
 */

/** HTML'e string olarak gömülecek değeri kaçışlar. */
export function escapeHTML(value) {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

const SAFE_STRING = /^[\w .,:/()+\-]*$/u;

/**
 * Override / config değeri: sonlu sayı, boolean veya kısa "güvenli" string.
 * Aksi halde undefined döner (değer yok sayılır).
 */
export function sanitizeScalar(value) {
	if (typeof value === 'number')  return Number.isFinite(value) ? value : undefined;
	if (typeof value === 'boolean') return value;
	if (typeof value === 'string' && value.length <= 64 && SAFE_STRING.test(value)) return value;
	return undefined;
}

/** Bileşen adı: kontrol/HTML karakterlerini at, uzunluğu sınırla. */
export function sanitizeName(value) {
	if (typeof value !== 'string') return '';
	return value.replace(/[<>"'&`\u0000-\u001f]/g, '').trim().slice(0, 60);
}

export const DIRECTIONS = new Set(['right', 'left', 'up', 'down']);
