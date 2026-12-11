'use strict';

/**
 * Net-weight canonicalisation.
 *
 * Field devices in the field produce two families of numbers:
 *
 *   decimal-point    1234.56   1,234.56   1234.567
 *   decimal-comma    1234,56   1.234,56   1234,567
 *
 * Keeping the exact decimal as a string (instead of going through a JS
 * number) means the value is byte-for-byte reproducible and cannot drift
 * when the same record is replayed from a different split.
 *
 * `numberFormat` may be:
 *   'auto'           (default) infer from the separators
 *   'dot-decimal'    '.' is the decimal mark, ',' only groups thousands
 *   'comma-decimal'  ',' is the decimal mark, '.' only groups thousands
 *
 * In 'auto' a lone ',' with exactly three digits after it and one to three
 * digits before it is read as a thousands separator ("1,234" -> 1234).
 * That is the one genuinely ambiguous spelling; choose an explicit format
 * when the source is known.
 */

const DIGITS = /^[0-9]+$/;

function invalid(reason) {
  return { ok: false, reason };
}

function groupingValid(groups) {
  if (groups.length < 2) return true;
  if (!DIGITS.test(groups[0])) return false;
  if (groups[0].length < 1 || groups[0].length > 3) return false;
  for (let i = 1; i < groups.length; i += 1) {
    if (groups[i].length !== 3 || !DIGITS.test(groups[i])) return false;
  }
  return true;
}

/**
 * @param {string} input raw field
 * @param {{numberFormat?: string}} [options]
 * @returns {{ok: true, value: string, decimalMark: null|'.'|','}|{ok:false, reason:string}}
 */
function parseNetWeight(input, options = {}) {
  const format = options.numberFormat || 'auto';
  if (format !== 'auto' && format !== 'dot-decimal' && format !== 'comma-decimal') {
    throw new RangeError(`unknown numberFormat: ${format}`);
  }

  const raw = String(input).trim();
  if (raw === '') return invalid('empty');

  let sign = '';
  let body = raw;
  if (body[0] === '+' || body[0] === '-') {
    sign = body[0] === '-' ? '-' : '';
    body = body.slice(1);
  }
  if (body === '') return invalid('no-digits');

  const lastDot = body.lastIndexOf('.');
  const lastComma = body.lastIndexOf(',');

  let decimalMark = null;
  let groupMark = null;

  if (format === 'dot-decimal') {
    decimalMark = '.';
    groupMark = ',';
  } else if (format === 'comma-decimal') {
    decimalMark = ',';
    groupMark = '.';
  } else if (lastDot >= 0 && lastComma >= 0) {
    // Two separator kinds: the rightmost one is the decimal mark.
    if (lastDot > lastComma) {
      decimalMark = '.';
      groupMark = ',';
    } else {
      decimalMark = ',';
      groupMark = '.';
    }
  } else if (lastComma >= 0) {
    const commaCount = body.split(',').length - 1;
    const digitsAfter = body.length - lastComma - 1;
    if (commaCount > 1) {
      groupMark = ',';
    } else if (digitsAfter === 3 && lastComma >= 1 && lastComma <= 3) {
      groupMark = ',';
    } else {
      decimalMark = ',';
    }
  } else if (lastDot >= 0) {
    decimalMark = '.';
  }

  let integerPart = body;
  let fractionPart = '';

  if (decimalMark !== null) {
    const at = body.lastIndexOf(decimalMark);
    if (at >= 0) {
      integerPart = body.slice(0, at);
      fractionPart = body.slice(at + 1);
    }
  }

  if (integerPart === '' && fractionPart === '') return invalid('no-digits');

  if (groupMark !== null && decimalMark !== null) {
    if (fractionPart.includes(groupMark)) return invalid('group-in-fraction');
  }
  if (fractionPart !== '' && !DIGITS.test(fractionPart)) return invalid('bad-fraction');
  if (integerPart !== '') {
    const groups = groupMark === null ? [integerPart] : integerPart.split(groupMark);
    if (groupMark !== null) {
      // A marker is only a thousands separator if every group checks out.
      if (!groupingValid(groups)) return invalid('bad-grouping');
    } else if (!DIGITS.test(integerPart)) {
      return invalid('bad-integer');
    }
    for (const group of groups) {
      if (!DIGITS.test(group)) return invalid('bad-integer');
    }
  }

  const integerDigits = integerPart === '' ? '0' : integerPart.split(groupMark === null ? '' : groupMark).join('');
  // only grouping separators were removed; digits otherwise untouched
  let normalisedInteger = integerDigits.replace(/^0+(?=[0-9])/, '');
  if (normalisedInteger === '') normalisedInteger = '0';

  const hasNonZero = /[1-9]/.test(integerDigits + fractionPart);
  const canonicalSign = sign === '-' && hasNonZero ? '-' : '';
  const canonical = fractionPart === ''
    ? canonicalSign + normalisedInteger
    : canonicalSign + normalisedInteger + '.' + fractionPart;

  return {
    ok: true,
    value: canonical,
    decimalMark: decimalMark === null ? null : decimalMark,
  };
}

module.exports = { parseNetWeight };
