import type { AccentId, KeyDef, KeyOutput, LayoutDef } from './types.js';

const char = (value: string): KeyOutput => ({ kind: 'char', value });
const dead = (accent: AccentId): KeyOutput => ({ kind: 'dead', value: accent });
const space: KeyOutput = { kind: 'space', value: ' ' };

/* ------------------------- 布局 A：拉丁重音（QWERTY） ------------------------- */

const layoutARows = [
  {
    keys: [
      { id: 'a-1', code: 'Backquote', label: '~ / ´', base: dead('tilde'), shift: char('~') },
      { id: 'a-2', code: 'Digit1', label: '1 !', base: char('1'), shift: char('!') },
      { id: 'a-3', code: 'Digit2', label: '2 @', base: char('2'), shift: char('@') },
      { id: 'a-4', code: 'Digit3', label: '3 #', base: char('3'), shift: char('#') },
      { id: 'a-5', code: 'Digit4', label: '4 $', base: char('4'), shift: char('$') },
      { id: 'a-6', code: 'Digit5', label: '5 %', base: char('5'), shift: char('%') },
      { id: 'a-7', code: 'Digit6', label: '6 ^', base: char('6'), shift: char('^') },
      { id: 'a-8', code: 'Digit7', label: '7 &', base: char('7'), shift: char('&') },
      { id: 'a-9', code: 'Digit8', label: '8 *', base: char('8'), shift: char('*') },
      { id: 'a-10', code: 'Digit9', label: '9 (', base: char('9'), shift: char('(') },
      { id: 'a-11', code: 'Digit0', label: '0 )', base: char('0'), shift: char(')') },
      { id: 'a-12', code: 'Minus', label: '- _', base: char('-'), shift: char('_') },
      { id: 'a-13', code: 'Equal', label: '= +', base: char('='), shift: char('+') },
    ],
  },
  {
    keys: [
      { id: 'a-q', code: 'KeyQ', label: 'q Q', base: char('q'), shift: char('Q') },
      { id: 'a-w', code: 'KeyW', label: 'w W', base: char('w'), shift: char('W') },
      { id: 'a-e', code: 'KeyE', label: 'e E', base: char('e'), shift: char('E') },
      { id: 'a-r', code: 'KeyR', label: 'r R', base: char('r'), shift: char('R') },
      { id: 'a-t', code: 'KeyT', label: 't T', base: char('t'), shift: char('T') },
      { id: 'a-y', code: 'KeyY', label: 'y Y', base: char('y'), shift: char('Y') },
      { id: 'a-u', code: 'KeyU', label: 'u U', base: char('u'), shift: char('U') },
      { id: 'a-i', code: 'KeyI', label: 'i I', base: char('i'), shift: char('I') },
      { id: 'a-o', code: 'KeyO', label: 'o O', base: char('o'), shift: char('O') },
      { id: 'a-p', code: 'KeyP', label: 'p P', base: char('p'), shift: char('P') },
      { id: 'a-lb', code: 'BracketLeft', label: '[ {', base: char('['), shift: char('{') },
      { id: 'a-rb', code: 'BracketRight', label: '] }', base: char(']'), shift: char('}') },
      { id: 'a-bs', code: 'Backslash', label: '\\ |', base: char('\\'), shift: char('|') },
    ],
  },
  {
    keys: [
      { id: 'a-a', code: 'KeyA', label: 'a A', base: char('a'), shift: char('A') },
      { id: 'a-s', code: 'KeyS', label: 's S', base: char('s'), shift: char('S') },
      { id: 'a-d', code: 'KeyD', label: 'd D', base: char('d'), shift: char('D') },
      { id: 'a-f', code: 'KeyF', label: 'f F', base: char('f'), shift: char('F') },
      { id: 'a-g', code: 'KeyG', label: 'g G', base: char('g'), shift: char('G') },
      { id: 'a-h', code: 'KeyH', label: 'h H', base: char('h'), shift: char('H') },
      { id: 'a-j', code: 'KeyJ', label: 'j J', base: char('j'), shift: char('J') },
      { id: 'a-k', code: 'KeyK', label: 'k K', base: char('k'), shift: char('K') },
      { id: 'a-l', code: 'KeyL', label: 'l L', base: char('l'), shift: char('L') },
      { id: 'a-sc', code: 'Semicolon', label: '; ´', base: char(';'), shift: dead('acute') },
      { id: 'a-qu', code: 'Quote', label: '" 重音', base: dead('acute'), shift: char('"') },
    ],
  },
  {
    keys: [
      { id: 'a-z', code: 'KeyZ', label: 'z Z', base: char('z'), shift: char('Z') },
      { id: 'a-x', code: 'KeyX', label: 'x X', base: char('x'), shift: char('X') },
      { id: 'a-c', code: 'KeyC', label: 'c C', base: char('c'), shift: char('C') },
      { id: 'a-v', code: 'KeyV', label: 'v V', base: char('v'), shift: char('V') },
      { id: 'a-b', code: 'KeyB', label: 'b B', base: char('b'), shift: char('B') },
      { id: 'a-n', code: 'KeyN', label: 'n N', base: char('n'), shift: char('N') },
      { id: 'a-m', code: 'KeyM', label: 'm M', base: char('m'), shift: char('M') },
      { id: 'a-co', code: 'Comma', label: ', <', base: char(','), shift: char('<') },
      { id: 'a-dot', code: 'Period', label: '. >', base: char('.'), shift: char('>') },
      { id: 'a-sl', code: 'Slash', label: '/ ?', base: char('/'), shift: char('?') },
    ],
  },
  {
    keys: [
      { id: 'a-space', code: 'Space', label: '空格', width: 5, base: space, shift: space },
    ],
  },
];

const layoutA: LayoutDef = {
  id: 'latin',
  name: '布局 A · 拉丁重音',
  description: '´ 重音在引号键（Shift 出 "），~ 重音在左上角 ` 键（Shift 出 ~）。á / ñ 组合失败时按原符号顺序落地。',
  accents: {
    acute: { name: '尖重音 acute', symbol: '´' },
    tilde: { name: '波浪重音 tilde', symbol: '~' },
  },
  rows: layoutARows,
  compose: {
    acute: {
      standalone: '´',
      letters: { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', y: 'ý' },
    },
    tilde: {
      standalone: '~',
      letters: { n: 'ñ', a: 'ã', o: 'õ' },
    },
  },
};

/* ------------------------- 布局 B：另一种自定义排法 ------------------------- */

const layoutBRows = [
  {
    keys: [
      { id: 'b-1', code: 'Backquote', label: '` ¨', base: char('`'), shift: char('¨') },
      { id: 'b-2', code: 'Digit1', label: '1 ¡', base: char('1'), shift: char('¡') },
      { id: 'b-3', code: 'Digit2', label: '2 “', base: char('2'), shift: char('“') },
      { id: 'b-4', code: 'Digit3', label: '3 ”', base: char('3'), shift: char('”') },
      { id: 'b-5', code: 'Digit4', label: '4 €', base: char('4'), shift: char('€') },
      { id: 'b-6', code: 'Digit5', label: '5 £', base: char('5'), shift: char('£') },
      { id: 'b-7', code: 'Digit6', label: '6 §', base: char('6'), shift: char('§') },
      { id: 'b-8', code: 'Digit7', label: '7 &', base: char('7'), shift: char('&') },
      { id: 'b-9', code: 'Digit8', label: '8 *', base: char('8'), shift: char('*') },
      { id: 'b-10', code: 'Digit9', label: '9 «', base: char('9'), shift: char('«') },
      { id: 'b-11', code: 'Digit0', label: '0 »', base: char('0'), shift: char('»') },
      { id: 'b-12', code: 'Minus', label: '- –', base: char('-'), shift: char('–') },
      { id: 'b-13', code: 'Equal', label: '= ≠', base: char('='), shift: char('≠') },
    ],
  },
  {
    keys: [
      { id: 'b-q', code: 'KeyQ', label: 'q Q', base: char('q'), shift: char('Q') },
      { id: 'b-w', code: 'KeyW', label: 'w W', base: char('w'), shift: char('W') },
      { id: 'b-e', code: 'KeyE', label: 'e E', base: char('e'), shift: char('E') },
      { id: 'b-r', code: 'KeyR', label: 'r R', base: char('r'), shift: char('R') },
      { id: 'b-t', code: 'KeyT', label: 't T', base: char('t'), shift: char('T') },
      { id: 'b-y', code: 'KeyY', label: 'y Y', base: char('y'), shift: char('Y') },
      { id: 'b-u', code: 'KeyU', label: 'u U', base: char('u'), shift: char('U') },
      { id: 'b-i', code: 'KeyI', label: 'i I', base: char('i'), shift: char('I') },
      { id: 'b-o', code: 'KeyO', label: 'o O', base: char('o'), shift: char('O') },
      { id: 'b-p', code: 'KeyP', label: 'p P', base: char('p'), shift: char('P') },
      { id: 'b-lb', code: 'BracketLeft', label: '（ 『', base: char('（'), shift: char('『') },
      { id: 'b-rb', code: 'BracketRight', label: '） 』', base: char('）'), shift: char('』') },
      { id: 'b-bs', code: 'Backslash', label: '\\ ´', base: dead('acute'), shift: char('´') },
    ],
  },
  {
    keys: [
      { id: 'b-a', code: 'KeyA', label: 'a A', base: char('a'), shift: char('A') },
      { id: 'b-s', code: 'KeyS', label: 's S', base: char('s'), shift: char('S') },
      { id: 'b-d', code: 'KeyD', label: 'd D', base: char('d'), shift: char('D') },
      { id: 'b-f', code: 'KeyF', label: 'f F', base: char('f'), shift: char('F') },
      { id: 'b-g', code: 'KeyG', label: 'g G', base: char('g'), shift: char('G') },
      { id: 'b-h', code: 'KeyH', label: 'h H', base: char('h'), shift: char('H') },
      { id: 'b-j', code: 'KeyJ', label: 'j J', base: char('j'), shift: char('J') },
      { id: 'b-k', code: 'KeyK', label: 'k K', base: char('k'), shift: char('K') },
      { id: 'b-l', code: 'KeyL', label: 'l L', base: char('l'), shift: char('L') },
      { id: 'b-sc', code: 'Semicolon', label: '; ~', base: char(';'), shift: dead('tilde') },
      { id: 'b-qu', code: 'Quote', label: "' ˇ", base: char("'"), shift: char('ˇ') },
    ],
  },
  {
    keys: [
      { id: 'b-z', code: 'KeyZ', label: 'z Z', base: char('z'), shift: char('Z') },
      { id: 'b-x', code: 'KeyX', label: 'x X', base: char('x'), shift: char('X') },
      { id: 'b-c', code: 'KeyC', label: 'c C', base: char('c'), shift: char('C') },
      { id: 'b-v', code: 'KeyV', label: 'v V', base: char('v'), shift: char('V') },
      { id: 'b-b', code: 'KeyB', label: 'b B', base: char('b'), shift: char('B') },
      { id: 'b-n', code: 'KeyN', label: 'n N', base: char('n'), shift: char('N') },
      { id: 'b-m', code: 'KeyM', label: 'm M', base: char('m'), shift: char('M') },
      { id: 'b-co', code: 'Comma', label: ', ‚', base: char(','), shift: char('‚') },
      { id: 'b-dot', code: 'Period', label: '. …', base: char('.'), shift: char('…') },
      { id: 'b-sl', code: 'Slash', label: '/ ¿', base: char('/'), shift: char('¿') },
    ],
  },
  {
    keys: [
      { id: 'b-space', code: 'Space', label: '空格', width: 5, base: space, shift: space },
    ],
  },
];

const layoutB: LayoutDef = {
  id: 'custom',
  name: '布局 B · 自定义符号位',
  description: '两个重音都挪了位置：´ 在反斜杠键，~ 藏在分号键的换挡位；同一实体键的默认/换挡字符与 A 完全不同。',
  accents: {
    acute: { name: '尖重音 acute', symbol: '´' },
    tilde: { name: '波浪重音 tilde', symbol: '~' },
  },
  rows: layoutBRows,
  compose: {
    // 故意只支持更少的组合，回放同一段序列时会出现“布局 A 能组合、布局 B 失败”的对照
    acute: {
      standalone: '´',
      letters: { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú' },
    },
    tilde: {
      standalone: '~',
      letters: { n: 'ñ', a: 'ã' },
    },
  },
};

export const LAYOUTS: LayoutDef[] = [layoutA, layoutB];

export function getLayout(id: string): LayoutDef {
  return LAYOUTS.find((l) => l.id === id) ?? layoutA;
}

/** 实体 code -> 当前布局的键定义 */
export function buildCodeIndex(layout: LayoutDef): Map<string, KeyDef> {
  const map = new Map<string, KeyDef>();
  for (const row of layout.rows) {
    for (const key of row.keys) {
      if (key.code) map.set(key.code, key);
    }
  }
  return map;
}

/** 键面主显示：默认字符，重音键显示重音符号 */
export function keyFace(key: KeyDef, shifted: boolean): string {
  const out = shifted ? key.shift : key.base;
  if (out.kind === 'dead') {
    return out.value === 'acute' ? '´' : '~';
  }
  if (out.kind === 'space') return '␣';
  return out.value;
}
