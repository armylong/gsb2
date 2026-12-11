/**
 * Errors and diagnostics. A malformed section end is reported as a range
 * running from the last point where the data still made sense to the first
 * byte that contradicted the expected end marker; recovery then skips to the
 * next real section header so an independent section still parses.
 */

import type { Diagnostic, DiagnosticCode, Position, Range, Severity } from './types';

export class ParseError extends Error {
  readonly code: DiagnosticCode;
  readonly range: Range;

  constructor(code: DiagnosticCode, message: string, range: Range) {
    super(message);
    this.name = 'ParseError';
    this.code = code;
    this.range = range;
  }
}

export function makeDiagnostic(
  code: DiagnosticCode,
  severity: Severity,
  message: string,
  range: Range,
  sectionIndex: number,
  imageNo: string | null,
): Diagnostic {
  return { code, severity, message, range, sectionIndex, imageNo };
}

export function rangeAt(start: Position, end: Position): Range {
  return { start, end };
}

/** Human-readable, 1-based location used in messages and CLI output. */
export function formatPosition(pos: Position): string {
  return `${pos.line}:${pos.column} (byte ${pos.byteOffset})`;
}

export function formatRange(range: Range): string {
  return `${formatPosition(range.start)}..${formatPosition(range.end)}`;
}

export function describeDiagnostic(diagnostic: Diagnostic): string {
  return `${diagnostic.severity} ${diagnostic.code} at ${formatRange(diagnostic.range)}: ${diagnostic.message}`;
}
