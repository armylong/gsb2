export type UrlKind = 'internal' | 'external' | 'dangerous' | 'data-image' | 'empty';

export interface UrlToken {
  kind: UrlKind;
  target: string;
  raw: string;
}

const DANGEROUS_SCHEME = /^(?:javascript|vbscript|livescript|mocha|file|jar|about|chrome)\s*:|^data\s*:(?!\s*image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon)\s*[;,])/i;
const DATA_IMAGE = /^data\s*:\s*image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon)\s*[;,]/i;
const EXTERNAL_SCHEME = /^(?:https?|ftp|wss?|blob|mailto|tel|urn)\s*:/i;

/** Strip control chars and entity remnants that hide a scheme. */
function normalizeUrl(value: string): string {
  return value
    .replace(/[\u0000-\u0020\u007f-\u009f]/g, '')
    .replace(/&(?:#0*9|#x0*9|#0*1[034]|#x0*[acde]|colon|tab|newline|amp);?/gi, '')
    .trim();
}

/**
 * Classify a single URL-ish value.
 * `allowDataImage` permits raster data URIs (safe, cannot execute or navigate).
 */
export function classifyUrl(raw: string, allowDataImage: boolean): UrlToken {
  const value = raw.trim();
  const compact = normalizeUrl(value);
  if (!compact) return { kind: 'empty', target: '', raw };
  if (/^#[A-Za-z0-9_\-\u0080-￿]+$/.test(compact)) {
    return { kind: 'internal', target: compact.slice(1), raw };
  }
  if (DATA_IMAGE.test(compact)) {
    return allowDataImage
      ? { kind: 'data-image', target: compact, raw }
      : { kind: 'external', target: compact, raw };
  }
  if (DANGEROUS_SCHEME.test(compact)) return { kind: 'dangerous', target: compact, raw };
  if (EXTERNAL_SCHEME.test(compact) || compact.startsWith('//')) {
    return { kind: 'external', target: compact, raw };
  }
  // Everything else (relative paths, bare filenames, `../x`, `foo.svg`) still
  // causes a network fetch once the SVG is served over HTTP.
  return { kind: 'external', target: compact, raw };
}

/**
 * Pull every `url(...)` out of an attribute/style value. When no url() form is
 * present, the trimmed value itself is classified if it looks like a URL.
 */
export function searchUrls(
  value: string,
  options: { bareHashIsRef?: boolean } = {},
): Array<UrlToken & { from: number; to: number }> {
  const out: Array<UrlToken & { from: number; to: number }> = [];
  const urlRe = /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]*))\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = urlRe.exec(value))) {
    const target = match[1] ?? match[2] ?? match[3] ?? '';
    out.push({ ...classifyUrl(target, true), from: match.index, to: match.index + match[0].length });
  }
  if (!out.length) {
    const trimmed = value.trim();
    if (trimmed) {
      const classified = classifyBareValue(trimmed, options.bareHashIsRef ?? false);
      if (classified) out.push({ ...classified, from: 0, to: value.length });
    }
  }
  return out;
}

const IMAGE_FILE = /\.(?:svg|png|jpe?g|gif|webp|css|js|ttf|woff2?)(?:[?#]|$)/i;
const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * Classify a bare (non-url()) value. `#abc` is a hex colour in paint contexts
 * and a reference in href contexts, hence the flag.
 */
function classifyBareValue(trimmed: string, bareHashIsRef: boolean): UrlToken | null {
  if (trimmed.startsWith('#')) {
    if (HEX_COLOR.test(trimmed)) {
      return bareHashIsRef ? classifyUrl(trimmed, true) : null;
    }
    if (/^#[A-Za-z_\-\u0080-\uFFFF][A-Za-z0-9_\-\u0080-\uFFFF]*$/.test(trimmed)) {
      return classifyUrl(trimmed, true);
    }
    return null;
  }
  if (/^(?:javascript|vbscript|file|http|https|ftp|wss?|blob|mailto|tel|jar|about|chrome|urn)\s*:/i.test(trimmed)) return classifyUrl(trimmed, true);
  if (trimmed.startsWith('//')) return classifyUrl(trimmed, true);
  if (/^\.\.?\//.test(trimmed) || trimmed.startsWith('/')) return classifyUrl(trimmed, true);
  if (IMAGE_FILE.test(trimmed)) return classifyUrl(trimmed, true);
  return null;
}

/** Find protocol-like substrings in free text (for reporting only). */
export function findProtocols(text: string, limit = 16): string[] {
  const hits: string[] = [];
  const re = /(?:javascript|vbscript|expression\(|@import|url\s*\(|data\s*:|http\s*:\/\/|https\s*:\/\/)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) && hits.length < limit) {
    hits.push(text.slice(match.index, match.index + 48).replace(/\s+/g, ' '));
  }
  return hits;
}
