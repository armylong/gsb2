/**
 * 安全防护核心（加固模式）：
 *  1. 地址参数严格白名单解析（键名语法 + schema + 值校验 + 危险内容标记）
 *  2. 跳转目标协议 / 同源白名单校验
 *  3. postMessage 来源精确匹配 + 消息协议 / 字段白名单校验
 *
 * 设计原则：不信任任何地址栏输入；不做递归深合并；配置为模块内冻结常量；
 * 所有模板插值经 HTML 转义；消息只把白名单字段写入状态。
 */
import { escapeHtml, safeDecodeComponent } from '../shared/dom';
import { PROTOCOL_NAME } from '../shared/types';
import type { AddressOverrides, LogCategory, LogEntry, WireMessage } from '../shared/types';
import type { SecurityLogStore } from '../shared/logger';

/* ---------------- 来源白名单（精确匹配，冻结） ---------------- */

const BASE_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

function buildOriginSet(): ReadonlySet<string> {
  const origins = new Set<string>(BASE_ORIGINS);
  if (typeof window !== 'undefined' && window.location?.origin) origins.add(window.location.origin);
  return Object.freeze(origins);
}

export const SECURE_ORIGIN_SET: ReadonlySet<string> = buildOriginSet();

export function isSecureOrigin(origin: unknown): origin is string {
  return typeof origin === 'string' && SECURE_ORIGIN_SET.has(origin);
}

/* ---------------- 跳转目标校验 ---------------- */

/**
 * 仅允许：
 *  - 同站绝对路径（/path、?query、#hash、./、../）
 *  - 与当前源同源的 http(s) URL
 * 拒绝：javascript:/data:/vbscript:/file: 等伪协议、协议相对外域、外域 http(s)、反斜杠混淆。
 * 返回可安全赋值给 location 的目标；非法返回 null。
 */
export function validateRedirect(raw: string): string | null {
  const t = String(raw ?? '').trim();
  if (!t) return null;

  // 纯片段 / 查询串 / 相对路径
  if (t.startsWith('#') || t.startsWith('?')) return t;
  if (t.startsWith('./') || t.startsWith('../')) return t;

  if (t.startsWith('/')) {
    if (t.includes('\\')) return null; // /\evil 之类的路径混淆
    if (t.startsWith('//')) {
      // 协议相对 URL：必须与当前源同源（localhost:4179 这类跨端口也会被拒）
      try {
        const u = new URL(t, window.location.origin);
        return u.origin === window.location.origin ? t : null;
      } catch {
        return null;
      }
    }
    return t;
  }

  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.origin !== window.location.origin) return null;
  return `${u.pathname}${u.search}${u.hash}` || '/';
}

/* ---------------- 危险内容扫描（用于记录，不用于“过滤掉数据”） ---------------- */

const DANGER_RULES: Array<{ re: RegExp; label: string }> = [
  { re: /<\s*\/?\s*(script|img|svg|iframe|object|embed|video|audio|source|body|input|form|details|a|button|select|textarea|link|meta|style|base|table|picture|canvas)\b/i, label: '危险HTML标签' },
  { re: /\bon\w+\s*=/i, label: '事件处理器属性' },
  { re: /javascript\s*:/i, label: 'javascript伪协议' },
  { re: /vbscript\s*:/i, label: 'vbscript伪协议' },
  { re: /data\s*:[a-z]+\/[a-z0-9.+-]+/i, label: 'data协议内容' },
  { re: /\bexpression\s*\(/i, label: 'CSS expression' },
  { re: /\{\{[\s\S]*?\}\}/, label: '模板表达式' },
  { re: /<\?/i, label: '处理指令' },
];

export function scanDanger(value: string): string[] {
  const hits: string[] = [];
  for (const rule of DANGER_RULES) {
    if (rule.re.test(value) && !hits.includes(rule.label)) hits.push(rule.label);
  }
  return hits;
}

export function summarize(target: string, max = 120): string {
  const s = String(target ?? '');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

/* ---------------- 地址参数严格 schema ---------------- */

type FieldKind = 'string' | 'enum' | 'stall' | 'redirect';
interface FieldSpec {
  kind: FieldKind;
  max?: number;
  values?: readonly string[];
}

/** 白名单参数：除此之外的一切键（含 __proto__/constructor/方括号/点号嵌套）一律拒绝 */
export const ADDRESS_SCHEMA: Record<string, FieldSpec> = {
  mode: { kind: 'enum', values: ['secure', 'vuln'] },
  q: { kind: 'string', max: 60 },
  stall: { kind: 'stall' },
  slogan: { kind: 'string', max: 80 },
  note: { kind: 'string', max: 220 },
  theme: { kind: 'enum', values: ['fresh', 'warm', 'dark'] },
  next: { kind: 'redirect' },
};

const KEY_GRAMMAR = /^[A-Za-z0-9_-]{1,32}$/;
const RESERVED_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);

export function classifyKey(key: string): LogCategory {
  if (/__proto__|constructor|prototype|__define|__lookup/i.test(key)) return 'prototype';
  if (/[[\].$]/.test(key)) return 'nested-path';
  return 'param-key';
}

export interface StrictParseResult {
  overrides: AddressOverrides;
  rejected: number;
  dangerousValues: number;
}

/**
 * 严格解析 search + hash。所有拦截都写入 log（携带原始异常键名 / 危险内容摘要）。
 * 注意：本函数绝不做递归合并、绝不触碰任何对象原型。
 */
export function parseStrictAddress(
  input: { search: string; hash: string },
  log: SecurityLogStore,
  vectorId?: string,
): StrictParseResult {
  const overrides: AddressOverrides = {};
  let rejected = 0;
  let dangerousValues = 0;

  const acceptKey = (key: string, value: string, channel: 'search' | 'hash') => {
    const sourceLabel = channel === 'search' ? '地址栏查询参数' : 'URL片段参数';

    // 1) 键名字法：不允许 [ ] . % 空格 等任何结构字符
    if (!KEY_GRAMMAR.test(key)) {
      rejected++;
      log.record({
        category: classifyKey(key),
        target: key,
        detail: `${sourceLabel}键名「${key}」含嵌套/编码/保留结构字符，违反键名白名单语法，整键拒绝（不解析为对象路径）`,
        action: 'blocked',
        vectorId,
      });
      return;
    }

    // 2) 保留原型名 / 未登记参数
    const lower = key.toLowerCase();
    if (RESERVED_KEYS.has(lower) || !(key in ADDRESS_SCHEMA)) {
      rejected++;
      const category: LogCategory = RESERVED_KEYS.has(lower) ? 'prototype' : classifyKey(key);
      log.record({
        category,
        target: key,
        detail: `${sourceLabel}键名「${key}」不在参数白名单（原型链/配置注入嫌疑），已丢弃，不参与任何对象合并`,
        action: 'blocked',
        vectorId,
      });
      return;
    }

    const spec = ADDRESS_SCHEMA[key];

    // 3) 取值校验
    if (spec.kind === 'enum') {
      if (!spec.values || !spec.values.includes(value)) {
        rejected++;
        log.record({ category: 'param-key', target: `${key}=${summarize(value, 60)}`, detail: `参数 ${key} 取值不在允许枚举 ${spec.values?.join('/') ?? ''} 内，已忽略`, action: 'blocked', vectorId });
        return;
      }
      if (key === 'theme') overrides.theme = value as AddressOverrides['theme'];
      // mode 由启动引导单独读取，此处不改变运行模式
      return;
    }

    if (spec.kind === 'stall') {
      if (!/^S\d{3}$/.test(value)) {
        rejected++;
        log.record({ category: 'param-key', target: `${key}=${value}`, detail: 'stall 必须匹配 /^S\\d{3}$/（如 S001），非法摊位标识已忽略', action: 'blocked', vectorId });
        return;
      }
      overrides.stall = value;
      return;
    }

    if (spec.kind === 'redirect') {
      const safe = validateRedirect(value);
      if (!safe) {
        rejected++;
        log.record({ category: 'protocol', target: summarize(value), detail: 'next/redirect 目标未通过协议与同源白名单校验，跳转已取消', action: 'blocked', vectorId });
        return;
      }
      overrides.next = safe;
      return;
    }

    // 字符串字段：长度限制 + 危险内容标记（数据保留，渲染时转义）
    if (value.length > (spec.max ?? 200)) {
      rejected++;
      log.record({ category: 'param-key', target: `${key}（长度 ${value.length}）`, detail: `字段 ${key} 超过最大长度 ${spec.max}，已忽略`, action: 'blocked', vectorId });
      return;
    }
    const dangers = scanDanger(value);
    if (dangers.length > 0) {
      dangerousValues++;
      log.record({
        category: 'xss',
        target: `${key}=${summarize(value)}`,
        detail: `字段 ${key} 检出危险内容（${dangers.join('、')}）：原值保留为业务数据，模板渲染时统一 HTML 转义，脚本零执行`,
        action: 'escaped',
        vectorId,
      });
    }
    (overrides as Record<string, string>)[key] = value;
  };

  const parseChannel = (text: string, channel: 'search' | 'hash') => {
    if (!text) return;
    let body = text;
    if (channel === 'search') {
      body = body.replace(/^\?/, '');
    } else {
      body = body.replace(/^#/, '');
      // 合法分享路由：#/stall/S001
      const route = /^\/?stall\/([^?#]+)/.exec(body);
      if (route) {
        const id = safeDecodeComponent(route[1]);
        if (/^S\d{3}$/.test(id)) {
          overrides.stall = id;
          log.record({ category: 'info', target: `#/stall/${id}`, detail: '合法片段分享路由，已定位摊位', action: 'info', vectorId });
        } else {
          rejected++;
          log.record({ category: 'fragment', target: summarize(body), detail: `片段路由中的摊位号「${id}」非法，已忽略`, action: 'blocked', vectorId });
        }
        return;
      }
      if (!body.includes('=')) {
        // 无键裸片段：安全模式不做任何片段回显/解析，直接记录
        rejected++;
        log.record({ category: 'fragment', target: summarize(safeDecodeComponent(body)), detail: '裸 URL 片段不含白名单键名，安全模式不解析、不回显，已忽略', action: 'blocked', vectorId });
        return;
      }
    }

    for (const pair of body.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const rawKey = eq === -1 ? pair : pair.slice(0, eq);
      const rawVal = eq === -1 ? '' : pair.slice(eq + 1);
      acceptKey(safeDecodeComponent(rawKey), safeDecodeComponent(rawVal), channel);
    }
  };

  parseChannel(input.search, 'search');
  parseChannel(input.hash, 'hash');
  return { overrides, rejected, dangerousValues };
}

/* ---------------- postMessage 消息严格校验 ---------------- */

const PATCH_KEYS = ['product', 'price', 'unit', 'origin', 'note', 'slogan'] as const;
const STRING_LIMITS: Record<string, number> = { product: 40, unit: 12, origin: 60, note: 300, slogan: 80 };
const TOP_KEYS = new Set(['protocol', 'type', 'from', 'ts', 'stallId', 'tag', 'patch', 'embed', 'entry']);
const MSG_TYPES = ['CHILD_HELLO', 'TAG_REQUEST', 'TAG_SYNC', 'TAG_UPDATE', 'SEC_LOG'] as const;

export type WireValidation =
  | { ok: true; msg: WireMessage }
  | { ok: false; category: LogCategory; target: string; detail: string; reason: string };

function fail(category: LogCategory, target: string, detail: string, reason: string): WireValidation {
  return { ok: false, category, target: summarize(target, 200), detail, reason };
}

function validateTagLike(tag: unknown, where: string): WireValidation & { tag?: unknown } {
  if (typeof tag !== 'object' || tag === null || Array.isArray(tag)) {
    return fail('message', where, 'tag 必须是对象', 'bad-tag');
  }
  const t = tag as Record<string, unknown>;
  if (typeof t.stallId !== 'string' || !/^S\d{3}$/.test(t.stallId)) {
    return fail('message', `tag.stallId=${String(t.stallId)}`, 'tag.stallId 格式非法', 'bad-tag-id');
  }
  for (const k of ['product', 'unit', 'origin', 'note', 'slogan']) {
    if (k in t && typeof t[k] !== 'string') return fail('message', `tag.${k}`, `tag.${k} 必须是字符串`, 'bad-tag-field');
    if (typeof t[k] === 'string' && (t[k] as string).length > STRING_LIMITS[k]) {
      return fail('message', `tag.${k}`, `tag.${k} 超长`, 'tag-too-long');
    }
  }
  if ('price' in t && (typeof t.price !== 'number' || !Number.isFinite(t.price) || t.price <= 0 || t.price > 1_000_000)) {
    return fail('message', `tag.price=${String(t.price)}`, 'tag.price 必须是 0~1000000 的数值', 'bad-tag-price');
  }
  return { ok: true, msg: {} as WireMessage };
}

export function validateWireMessage(data: unknown): WireValidation {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return fail('message', typeof data === 'string' ? summarize(data) : String(data), '消息体必须是 JSON 对象（收到非对象消息）', 'bad-shape');
  }
  const d = data as Record<string, unknown>;

  if (d.protocol !== PROTOCOL_NAME) {
    return fail('message', String(d.protocol ?? '(缺失)'), `协议标识不匹配，要求 ${PROTOCOL_NAME}，疑似伪造/旧版消息`, 'bad-protocol');
  }
  if (typeof d.type !== 'string' || !MSG_TYPES.includes(d.type as (typeof MSG_TYPES)[number])) {
    return fail('message', String(d.type), '未知消息类型', 'bad-type');
  }
  const extraTop = Object.keys(d).filter((k) => !TOP_KEYS.has(k));
  if (extraTop.length > 0) {
    const isProto = extraTop.some((k) => /proto|constructor|prototype/i.test(k));
    return fail(
      isProto ? 'prototype' : 'permission',
      extraTop.join(','),
      `消息含协议白名单之外的顶层字段「${extraTop.join(',')}」（角色/权限/原型注入嫌疑），整包拒绝`,
      'extra-top-fields',
    );
  }
  if (d.from !== 'main' && d.from !== 'child') {
    return fail('message', String(d.from), 'from 必须是 main 或 child', 'bad-from');
  }
  if (typeof d.ts !== 'number' || !Number.isFinite(d.ts)) {
    return fail('message', String(d.ts), 'ts 必须是数值时间戳', 'bad-ts');
  }

  const type = d.type as WireMessage['type'];

  if (type === 'TAG_UPDATE') {
    if (typeof d.stallId !== 'string' || !/^S\d{3}$/.test(d.stallId)) {
      return fail('message', String(d.stallId), 'stallId 必须匹配 /^S\\d{3}$/', 'bad-stall-id');
    }
    const patch = d.patch;
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      return fail('message', 'patch', 'patch 必须是对象', 'bad-patch');
    }
    const p = patch as Record<string, unknown>;
    const badKeys = Object.keys(p).filter((k) => !PATCH_KEYS.includes(k as (typeof PATCH_KEYS)[number]));
    if (badKeys.length > 0) {
      const isProto = badKeys.some((k) => /proto|constructor|prototype/i.test(k));
      return fail(
        isProto ? 'prototype' : 'permission',
        badKeys.join(','),
        `补丁包含价签字段白名单之外的键「${badKeys.join(',')}」（role/权限/原型污染），整包拒绝且不写入任何状态`,
        'bad-patch-key',
      );
    }
    for (const k of PATCH_KEYS) {
      if (!(k in p)) continue;
      const v = p[k];
      if (k === 'price') {
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 1_000_000) {
          return fail('message', `price=${String(v)}`, '价格必须是 0~1000000 之间的有限数值', 'bad-price');
        }
      } else if (typeof v !== 'string') {
        return fail('message', k, `字段 ${k} 必须是字符串`, 'bad-field-type');
      } else if (v.length > STRING_LIMITS[k]) {
        return fail('message', k, `字段 ${k} 超过长度上限 ${STRING_LIMITS[k]}`, 'field-too-long');
      }
    }
  } else if (type === 'TAG_SYNC') {
    const checked = validateTagLike(d.tag, 'tag');
    if (!checked.ok) return checked;
    if (d.stallId != null && (typeof d.stallId !== 'string' || !/^S\d{3}$/.test(d.stallId))) {
      return fail('message', String(d.stallId), 'stallId 格式非法', 'bad-stall-id');
    }
  } else if (type === 'CHILD_HELLO') {
    if (d.embed != null && typeof d.embed !== 'boolean') {
      return fail('message', 'embed', 'embed 必须是布尔值', 'bad-embed');
    }
  } else if (type === 'SEC_LOG') {
    if (typeof d.entry !== 'object' || d.entry === null) {
      return fail('message', 'entry', 'SEC_LOG 必须携带 entry 对象', 'bad-sec-log');
    }
  }

  return { ok: true, msg: d as unknown as WireMessage };
}

/** 安全模板插值：HTML 转义 */
export const secureEscape = escapeHtml;

/** 供子窗体复用的来源判定 + 消息校验打包 */
export const secureGuard = { isAllowedOrigin: isSecureOrigin, validateWireMessage, validateRedirect, scanDanger };
