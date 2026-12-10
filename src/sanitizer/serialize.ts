/**
 * Shared escaping helpers and build-tree types.
 *
 * Serialization itself lives in `sanitize.ts` so the output is produced in a
 * single pass with document-level context (root id, viewBox fallback and
 * namespace declarations) available.
 */

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

export interface BuildAttribute {
  name: string;
  value: string;
}

export interface BuildElement {
  name: string;
  attrs: BuildAttribute[];
  children: BuildNode[];
}

export type BuildNode = BuildElement | { text: string } | { rawCss: string };

/** Escape character data; `&` is included so entities are never re-decoded. */
export function escapeText(value: string): string {
  return value.replace(/[&<>]/g, (ch) => XML_ESCAPES[ch] ?? ch);
}

/** Escape an attribute value, dropping control characters first. */
export function escapeAttribute(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[&<>"]/g, (ch) => XML_ESCAPES[ch] ?? ch);
}

/**
 * Style text is serialized as ordinary XML text, so `<` must be escaped. CSS
 * never needs literal angle brackets once `content`/`behavior` are stripped,
 * but escaping keeps a hostile `</style>` from ending the block early.
 */
export function escapeCssText(css: string): string {
  return css.replace(/[&<>]/g, (ch) => XML_ESCAPES[ch] ?? ch);
}
