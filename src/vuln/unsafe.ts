/**
 * 【漏洞对照专用】不安全的地址参数解析与深合并实现。
 * 这些代码刻意保留安全复盘所指出的真实缺陷，用于在 vuln 模式下完整复现；
 * 安全模式（SecurePolicy）完全不引用本文件。
 */
import { safeDecodeComponent } from '../shared/dom';

/**
 * 脆弱的方括号 / 点号路径赋值：
 * 沿路径直接取 `cur[key]` 作为下一层目标；当键为 `__proto__` 时，
 * 拿到的是 Object.prototype，后续写入即造成原型链污染。
 */
export function looseSetPath(root: Record<string, unknown>, tokens: string[], value: unknown): void {
  let cur: any = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const key = tokens[i];
    const next = cur[key];
    if (next === null || typeof next !== 'object') {
      cur[key] = {};
    }
    cur = cur[key]; // ← 缺陷点：未拦截 __proto__ / constructor / prototype
  }
  cur[tokens[tokens.length - 1]] = value;
}

/** 把 `a[b][c]` / `a.b.c` 形式的键切成路径段 */
export function tokenizeLooseKey(rawKey: string): string[] {
  const decoded = safeDecodeComponent(rawKey);
  const tokens: string[] = [];
  for (const dotPart of decoded.split('.')) {
    const m = /^([^[\]]*)((?:\[[^\]]*\])*)$/.exec(dotPart);
    if (!m) {
      tokens.push(dotPart);
      continue;
    }
    if (m[1]) tokens.push(m[1]);
    const brackets = [...m[2].matchAll(/\[([^\]]*)\]/g)];
    for (const b of brackets) tokens.push(b[1]); // 空 [] 也保留为空串
  }
  return tokens;
}

/** 脆弱解析一个查询串 / hash 体为嵌套对象（副作用：可能污染原型） */
export function looseParseChannel(body: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const pair of body.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const rawKey = eq === -1 ? pair : pair.slice(0, eq);
    const rawVal = eq === -1 ? '' : pair.slice(eq + 1);
    const key = safeDecodeComponent(rawKey);
    const value = safeDecodeComponent(rawVal);
    if (/[[\].]/.test(key) || key.includes('.')) {
      const tokens = tokenizeLooseKey(rawKey);
      looseSetPath(root, tokens, value);
    } else {
      root[key] = value; // 扁平键直接赋值（__proto__ 字符串赋值会被 setter 忽略，但键名本身已进入攻击面）
    }
  }
  return root;
}

export function looseParseAddress(input: { search: string; hash: string }): {
  params: Record<string, unknown>;
  rawKeys: string[];
} {
  const searchBody = input.search.replace(/^\?/, '');
  let hashBody = input.hash.replace(/^#/, '');
  // 脆弱地把裸 hash 也当作“标语/片段”接收（无键通道）
  const rawKeys: string[] = [];
  const searchParams = looseParseChannel(searchBody);
  if (searchBody) rawKeys.push(...searchBody.split('&').map((p) => p.split('=')[0] ?? ''));

  let hashParams: Record<string, unknown> = {};
  if (hashBody) {
    if (!hashBody.includes('=')) {
      // 裸片段：直接挂到 __rawFragment__，由上层映射为 slogan
      hashParams = { __rawFragment__: safeDecodeComponent(hashBody) };
    } else {
      hashParams = looseParseChannel(hashBody);
      rawKeys.push(...hashBody.split('&').map((p) => p.split('=')[0] ?? ''));
    }
  }
  return { params: { ...searchParams, ...hashParams }, rawKeys };
}

function isMergeable(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === 'object' && value !== null;
}

/**
 * 脆弱深合并：递归合并对象/数组，不校验键名、不使用 hasOwn、
 * 对 `__proto__` 段不设防，且直接 mutate 目标（默认配置会被永久改写）。
 */
export function vulnerableDeepMerge<T extends Record<string, any>>(target: T, source: Record<string, unknown>): T {
  for (const key of Object.keys(source)) {
    const sv = source[key];
    const tv = (target as Record<string, unknown>)[key];
    if (isMergeable(sv) && isMergeable(tv)) {
      vulnerableDeepMerge(tv as Record<string, unknown>, sv as Record<string, unknown>);
    } else if (isMergeable(sv) && tv == null) {
      // 源是对象而目标没有：直接挂接（可能挂到原型访问器返回的对象上）
      (target as Record<string, unknown>)[key] = Array.isArray(sv) ? [...sv] : { ...sv };
    } else {
      (target as Record<string, unknown>)[key] = sv;
    }
  }
  return target;
}

/** 宽松读取配置值：不区分普通字符串与 DOM 命名元素（clobber gadget 的一环） */
export function looseConfigValue(cfg: any, key: string): unknown {
  const v = cfg?.[key];
  if (v != null && typeof v === 'object' && 'value' in v && typeof (v as { value: unknown }).value === 'string') {
    return (v as { value: string }).value;
  }
  return v;
}
