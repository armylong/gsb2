/** Tiny DOM helpers. No framework, no build step beyond Vite. */

export type Attrs = Record<string, string | number | boolean | null | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  children: (Node | string | null | undefined)[] = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else if (k.startsWith('on') && typeof v === 'string') continue;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined) continue;
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function s<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  children: (Node | string | null | undefined)[] = [],
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    el.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined) continue;
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function fieldRow(label: string, control: HTMLElement, hint?: string): HTMLElement {
  return h('label', { class: 'field' }, [
    h('span', { class: 'field-label', text: label }),
    control,
    hint ? h('span', { class: 'field-hint', text: hint }) : null,
  ]);
}

export function numberField(opts: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  onChange: (v: number) => void;
}): { root: HTMLElement; input: HTMLInputElement } {
  const input = h('input', {
    type: 'number',
    value: String(opts.value),
    min: opts.min ?? '',
    max: opts.max ?? '',
    step: opts.step ?? 0.1,
    class: 'num-input',
  });
  input.addEventListener('change', () => {
    const v = Number(input.value);
    if (Number.isFinite(v)) opts.onChange(v);
  });
  const root = fieldRow(opts.label + (opts.unit ? ` (${opts.unit})` : ''), input);
  return { root, input };
}

export function sliderRow(opts: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onInput: (v: number) => void;
  format?: (v: number) => string;
}): { root: HTMLElement; input: HTMLInputElement; valueEl: HTMLElement } {
  const valueEl = h('span', { class: 'slider-value', text: (opts.format ?? ((v: number) => v.toFixed(1)))(opts.value) });
  const input = h('input', { type: 'range', min: opts.min, max: opts.max, step: opts.step, value: opts.value, class: 'range-input' });
  input.addEventListener('input', () => {
    const v = Number(input.value);
    valueEl.textContent = (opts.format ?? ((x: number) => x.toFixed(1)))(v);
    opts.onInput(v);
  });
  const root = h('div', { class: 'slider-row' }, [h('span', { class: 'field-label', text: opts.label }), input, valueEl]);
  return { root, input, valueEl };
}

export function toggle(label: string, checked: boolean, onChange: (v: boolean) => void): { root: HTMLElement; input: HTMLInputElement } {
  const input = h('input', { type: 'checkbox', class: 'checkbox', ...(checked ? { checked: 'checked' } : {}) });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const root = h('label', { class: 'toggle' }, [input, h('span', { text: label })]);
  return { root, input };
}

export function button(label: string, onClick: () => void, opts: { primary?: boolean } = {}): HTMLButtonElement {
  const b = h('button', { class: opts.primary ? 'btn btn-primary' : 'btn', text: label, type: 'button' });
  b.addEventListener('click', onClick);
  return b;
}

export function sectionHeader(title: string, subtitle?: string): HTMLElement {
  return h('div', { class: 'panel-head' }, [
    h('h2', { text: title }),
    subtitle ? h('p', { class: 'panel-sub', text: subtitle }) : null,
  ]);
}

export function badge(text: string, tone: 'ok' | 'warn' | 'bad' | 'muted' = 'muted'): HTMLElement {
  return h('span', { class: `badge badge-${tone}`, text });
}

export function downloadText(filename: string, text: string, type = 'application/json'): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
