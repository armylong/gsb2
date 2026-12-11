'use strict';

// A position is {line, column} (both 1-based, column in code points).
// A diagnostic is a plain object so it survives structuredClone across work
// threads and JSON serialisation without custom revivers.

function fmtLocation(scenario, location) {
  if (!location) return `${scenario}:?`;
  if (!location.column) return `${scenario}:${location.line}`;
  return `${scenario}:${location.line}:${location.column}`;
}

// Stable code -> human text mapping used by CLI and diagnostic exports.
const MESSAGES = {
  'E_UNKNOWN_KIND': (d) => `unknown line kind "${d.word}"`,
  'E_MALFORMED': (d) => `malformed ${d.what || 'line'}`,
  'E_SCOPE_REDEFINED': (d) => `scenario "${d.scenario}" declared more than once`,
  'E_DUP_FIXTURE': (d) => `duplicate fixture id "${d.fixtureId}"`,
  'E_DUP_FIELD': (d) => `duplicate field "${d.field}"`,
  'E_DUP_ALIAS': (d) => `alias "${d.name}" declared more than once`,
  'E_ALIAS_COLLIDES': (d) => `name "${d.name || d.fixtureId}" is declared both as an alias and as a fixture id`,
  'E_MISSING_REF': (d) => `reference "${d.alias}" targets undefined fixture "${d.target}"`,
  'E_CYCLE': (d) => `alias cycle: ${d.path.join(' -> ')}`,
  'E_UNCLOSED_SCENARIO': (d) => `scenario "${d.scenario}" has no closing "end"`,
  'E_UNTERMINATED_NOTE': (d) => `note block for "${d.target}" has no "endnote"`,
  'E_VALUE': (d) => `invalid value for "${d.field}": ${d.reason}`,
};

function text(d) {
  const f = MESSAGES[d.code];
  return f ? f(d) : d.code + (d.hint ? ': ' + d.hint : '');
}

module.exports = { fmtLocation, MESSAGES, text };
