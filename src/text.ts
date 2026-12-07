import { FONT_STACK } from './types';

// Canvas-based text measurement so wrapped lines and card heights are exactly
// the same in the React view and in the exported standalone SVG.

let measureCtx: CanvasRenderingContext2D | null | undefined;

function getCtx(): CanvasRenderingContext2D | null {
  if (measureCtx === undefined) {
    try {
      const canvas = document.createElement('canvas');
      measureCtx = canvas.getContext('2d');
    } catch {
      measureCtx = null;
    }
  }
  return measureCtx;
}

export function fontString(sizePx: number, weight: number | string = 400): string {
  return `${weight} ${sizePx}px ${FONT_STACK}`;
}

export function textWidth(text: string, font: string): number {
  const ctx = getCtx();
  if (!ctx) {
    // Rough fallback for non-DOM environments.
    let w = 0;
    for (const ch of text) w += /[⺀-鿿　-〿＀-￯]/.test(ch) ? sizeOf(font) * 1.02 : sizeOf(font) * 0.56;
    return w;
  }
  ctx.font = font;
  return ctx.measureText(text).width;
}

function sizeOf(font: string): number {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  return m ? parseFloat(m[1]) : 13;
}

/**
 * Greedy wrap. CJK breaks per character; latin runs break at spaces when a
 * word would overflow. Explicit '\n' forces a new line.
 */
/** Closing punctuation that must not start a wrapped line (Chinese typography). */
const NO_LINE_START = new Set('。，、；：！？）】》」』”’…·'.split(''));

/**
 * Greedy wrap. CJK breaks per character; latin runs break at spaces when a
 * word would overflow. Explicit '\n' forces a new line. Closing punctuation
 * is kept with the preceding character.
 */
export function wrapText(text: string, maxWidth: number, font: string): string[] {
  const source = text ?? '';
  if (source.length === 0) return [''];
  const out: string[] = [];
  let line = '';

  for (const ch of source) {
    if (ch === '\n') {
      out.push(line);
      line = '';
      continue;
    }
    const candidate = line + ch;
    if (line.length > 0 && textWidth(candidate, font) > maxWidth) {
      if (NO_LINE_START.has(ch) && line.length >= 2) {
        // Pull the last character of the current line down with the punctuation.
        out.push(line.slice(0, -1));
        line = line.slice(-1) + ch;
      } else {
        const lastSpace = line.lastIndexOf(' ');
        if (lastSpace > 0 && /[A-Za-z0-9]/.test(ch)) {
          out.push(line.slice(0, lastSpace));
          line = line.slice(lastSpace + 1) + ch;
        } else {
          out.push(line);
          line = ch;
        }
      }
    } else {
      line = candidate;
    }
  }
  out.push(line);
  return out.length ? out : [''];
}
