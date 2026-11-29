/** textarea 的 selection 是 UTF-16 偏移，引擎按码点工作，这里做转换 */

export function utf16ToCodePoint(value: string, utf16Index: number): number {
  let cp = 0;
  for (let i = 0; i < utf16Index && i < value.length; ) {
    const isPair =
      i + 1 < value.length &&
      value.charCodeAt(i) >= 0xd800 &&
      value.charCodeAt(i) <= 0xdbff;
    i += isPair ? 2 : 1;
    cp += 1;
  }
  return cp;
}

export function codePointToUtf16(value: string, cpIndex: number): number {
  let cp = 0;
  let i = 0;
  while (cp < cpIndex && i < value.length) {
    const isPair =
      i + 1 < value.length &&
      value.charCodeAt(i) >= 0xd800 &&
      value.charCodeAt(i) <= 0xdbff;
    i += isPair ? 2 : 1;
    cp += 1;
  }
  return i;
}

export function readSelection(el: HTMLTextAreaElement) {
  return {
    anchor: utf16ToCodePoint(el.value, el.selectionStart),
    focus: utf16ToCodePoint(el.value, el.selectionEnd),
  };
}

/** 把引擎的码点选区写回 textarea */
export function writeSelection(
  el: HTMLTextAreaElement,
  anchor: number,
  focus: number,
): void {
  const s = codePointToUtf16(el.value, anchor);
  const f = codePointToUtf16(el.value, focus);
  el.setSelectionRange(Math.min(s, f), Math.max(s, f));
}
