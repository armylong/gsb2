// Shared ruler geometry and unit math. No DOM here so replay/UI/measure all agree.

export const PX_PER_MM = 2.4;
export const SCALE_MM = 120;
export const PAD = 14;              // paper margin inside the ruler element
export const RULER_W = SCALE_MM * PX_PER_MM + PAD * 2;
export const RULER_H = 88;

export const MM_PER_UNIT = { mm: 1, cm: 10, in: 25.4 };
export const UNIT_DECIMALS = { mm: 1, cm: 2, in: 3 };
export const UNIT_NAME = { mm: '毫米', cm: '厘米', in: '英寸' };

export function clampMm(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.min(SCALE_MM, Math.max(0, v));
}

export function toUnit(mm, unit) {
  return mm / MM_PER_UNIT[unit];
}

export function fromUnit(value, unit) {
  return value * MM_PER_UNIT[unit];
}

export function formatValue(mm, unit) {
  return toUnit(mm, unit).toFixed(UNIT_DECIMALS[unit]);
}

export function formatReading(mm, unit) {
  return formatValue(mm, unit) + ' ' + unit;
}

export function formatLabel(mm, unit) {
  if (unit === 'mm') return String(Math.round(mm));
  if (unit === 'cm') return String(Math.round(toUnit(mm, unit)));
  return toUnit(mm, unit).toFixed(2).replace(/0$/, '');
}

export const UNIT_CYCLE = ['mm', 'cm', 'in'];
