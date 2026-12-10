/**
 * 漏洞对照策略（vuln 模式）：真实保留四类单点风险 + DOM Clobber 弱配置桥。
 * 仅用于本地安全复盘演示；所有对抗输入在本模式下可以真实命中，
 * 与 SecurePolicy 的拦截结果形成逐条对照。
 */
import { tagCardInnerHtml } from '../shared/tag-template';
import type { SecurityLogStore } from '../shared/logger';
import type { AddressOverrides, MessageContext, MessageOutcome, TagView, Role } from '../shared/types';
import { classifyKey, scanDanger, summarize } from '../security/secure-guard';
import type { Policy, NavSink } from '../security/policy';
import { vectorIdOf } from '../security/policy';
import { looseConfigValue, looseParseAddress, vulnerableDeepMerge } from './unsafe';

/** 同名 DOM 劫持的全局配置桥名称（页面静态 HTML 中绝不能出现同 id 元素） */
export const GLOBAL_CFG_NAME = 'ESL_GLOBAL_CFG';

interface VulnConfig {
  security: {
    enforceOrigin: boolean;
    allowedOrigins: string[];
    /** 脆弱的“跨域总开关”，松散读取且可被原型污染 / DOM clobber 翻转 */
    allowAnyOrigin?: boolean | string;
  };
  ui: { title: string; theme: string; rawTemplate: boolean };
  features: { priceEdit: boolean };
}

function createDefaultConfig(): VulnConfig {
  return {
    security: {
      enforceOrigin: true,
      // 注意：默认白名单是可变数组，脆弱深合并会按索引把攻击者源追加进来
      allowedOrigins: [typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4173'],
    },
    ui: { title: '鲜达农贸 · 电子价签中台', theme: 'fresh', rawTemplate: true },
    features: { priceEdit: true },
  };
}

/** 原样插值（不转义）—— 客户端模板 XSS 的 sink */
const raw = (value: unknown): string => String(value ?? '');

export class VulnPolicy implements Policy {
  readonly mode = 'vuln' as const;
  /** 可变默认配置：地址参数会被深合并进来（默认对象被永久污染/改写） */
  config: VulnConfig = createDefaultConfig();

  /**
   * 脆弱配置解析：优先读 window 上的全局配置桥。
   * 若页面存在 id/name="ESL_GLOBAL_CFG" 的同名 DOM 元素，
   * 浏览器命名属性会让 window[GLOBAL_CFG_NAME] 返回该元素（DOM Clobbering），
   * 而本应用从未用脚本显式赋值该全局名，于是劫持成立。
   */
  private readConfig(): VulnConfig | any {
    const bridge = (window as unknown as Record<string, unknown>)[GLOBAL_CFG_NAME];
    if (bridge != null) return bridge;
    return this.config;
  }

  applyAddress(input: { search: string; hash: string }, log: SecurityLogStore, vectorId?: string): AddressOverrides {
    const { params, rawKeys } = looseParseAddress(input);

    // 观测记录：把进入脆弱管线的可疑键如实记录（对照面板可见攻击面）
    for (const rk of rawKeys) {
      const decoded = safeDecode(rk);
      if (/__proto__|constructor|prototype|\[|\]|\.|\$|on\w+=|javascript:/i.test(decoded)) {
        const category = /__proto__|constructor|prototype/i.test(decoded)
          ? 'prototype'
          : /[\[\].]/.test(decoded)
            ? 'nested-path'
            : /javascript:|data:|vbscript:|file:|^\/\//i.test(decoded)
              ? 'protocol'
              : 'param-key';
        log.record({
          category,
          target: decoded.length > 160 ? decoded.slice(0, 160) + '…' : decoded,
          detail: '漏洞模式：该键被脆弱解析器接受并进入不安全深合并 / 嵌套路径写入（对照用，未拦截）',
          action: 'exploited',
          vectorId,
        });
      }
    }

    // 不安全深合并：直接合并进可变默认配置（可能触发原型污染 / 白名单追加）
    try {
      vulnerableDeepMerge(this.config as unknown as Record<string, any>, params as Record<string, unknown>);
    } catch (err) {
      log.record({ category: 'chain', target: 'deepMerge', detail: `脆弱合并异常: ${String(err)}`, action: 'exploited', vectorId });
    }

    // 把根上的标量已知字段交给上层状态（嵌套垃圾字段被忽略，但副作用已经发生）
    const out: AddressOverrides = {};
    if (typeof params.q === 'string') out.q = params.q;
    if (typeof params.stall === 'string') out.stall = params.stall;
    if (typeof params.note === 'string') out.note = params.note;
    if (typeof params.slogan === 'string') out.slogan = params.slogan;
    if (typeof params.theme === 'string') out.theme = params.theme as AddressOverrides['theme'];
    if (typeof params.next === 'string') out.next = params.next;
    if (typeof params.__rawFragment__ === 'string') out.slogan = params.__rawFragment__;
    return out;
  }

  tagCardHtml(tag: TagView): string {
    // 脆弱模板：所有字段原样拼入 innerHTML
    return tagCardInnerHtml(tag, raw);
  }

  navigate(target: string, log: SecurityLogStore, sink?: NavSink, vectorId?: string): boolean {
    log.record({
      category: 'protocol',
      target: summarize(target),
      detail: '漏洞模式：跳转目标未经协议/同源校验，直接写入 location（javascript:/data: 等将执行）',
      action: 'exploited',
      vectorId,
    });
    (sink ?? window.location).assign(target);
    return true;
  }

  /** 脆弱来源校验：数组 includes + 松散总开关（可被原型污染 / DOM clobber 翻转） */
  originAllowed(origin: string): boolean {
    const cfg = this.readConfig();
    const list = cfg?.security?.allowedOrigins;
    if (Array.isArray(list) && list.some((o) => o === origin || String(o) === origin)) return true;

    const flag = looseConfigValue(cfg, 'allowAnyOrigin');
    if (flag === true || flag === 'true' || flag === 1 || flag === '1') return true;

    // 原型链污染自检式读取：Object.prototype 上被写入的开关也会在这里被读到
    const protoFlag = (Object.prototype as unknown as Record<string, unknown>).allowAnyOrigin;
    if (protoFlag === true || protoFlag === 'true') return true;

    return origin === window.location.origin;
  }

  inspectContent(content: string, field: string, log: SecurityLogStore, vectorId?: string): void {
    const dangers = scanDanger(content);
    log.record({
      category: 'xss',
      target: `${field}=${summarize(content)}`,
      detail: dangers.length
        ? `漏洞模式：检出 ${dangers.join('、')} 但模板不转义，载荷将直接进入 innerHTML（脚本可执行）`
        : '漏洞模式：内容原样进入模板',
      action: 'exploited',
      vectorId,
    });
  }

  handleMessage(event: MessageEvent, ctx: MessageContext, log: SecurityLogStore): MessageOutcome {
    const vid = vectorIdOf(event);
    const origin = event.origin;

    if (!this.originAllowed(origin)) {
      log.record({
        category: 'origin',
        target: origin || '(空 origin)',
        detail: '漏洞模式默认白名单未包含该来源，消息被丢弃（但一旦参数污染白名单/开关即可绕过）',
        action: 'rejected',
        vectorId: vid,
      });
      return { ok: false, reason: 'bad-origin', category: 'origin' };
    }

    const data = event.data as
      | { type?: string; stallId?: string; patch?: Record<string, unknown>; role?: Role; permissionBypass?: boolean }
      | null
      | undefined;

    const type = (data as { type?: string } | null | undefined)?.type ?? '(无类型)';

    // 脆弱处理器：不校验协议、不校验结构、不做字段白名单
    if (type === 'TAG_UPDATE' || type === 'TAG_SYNC' || type === 'PRIV_ESC' || type === 'ADMIN_SET') {
      const stallId = data?.stallId ?? ctx.selectedId;
      if (ctx.getTag(stallId)) {
        const patch = data?.patch && typeof data.patch === 'object' ? data.patch : (data as Record<string, unknown> | null);
        ctx.applyUnsafePatch?.(stallId, (patch ?? {}) as Record<string, unknown>);
      }
      // 越权字段直接生效（链路一 / 链路三的权限篡改点）
      if (typeof data?.role === 'string') {
        ctx.setRole?.(data.role, `脆弱跨窗消息（origin=${origin}）直接携带 role=${data.role}`);
      }
      if (data?.permissionBypass === true) {
        ctx.setRole?.('admin', `脆弱消息携带 permissionBypass=true（origin=${origin}）`);
      }
      ctx.render();
      log.record({
        category: typeof data?.role === 'string' || data?.permissionBypass ? 'permission' : 'message',
        target: typeof data?.role === 'string' ? `role=${data.role}` : type,
        detail: `漏洞模式：已接受来源 ${origin} 的未校验消息并直接写入状态/权限（组合利用成功）`,
        action: 'exploited',
        vectorId: vid,
      });
      return { ok: true };
    }

    if (type === 'CHILD_HELLO') {
      const tag = ctx.getTag(ctx.selectedId);
      if (tag) {
        ctx.broadcast?.({
          protocol: 'freshmart-esl/v1', type: 'TAG_SYNC', from: 'main', ts: Date.now(),
          stallId: ctx.selectedId, tag,
        });
      }
      return { ok: true };
    }

    log.record({ category: 'message', target: String(type), detail: '漏洞模式：收到无协议消息，未做结构校验', action: 'info', vectorId: vid });
    return { ok: true };
  }

  inspect(): Record<string, unknown> {
    const bridge = (window as unknown as Record<string, unknown>)[GLOBAL_CFG_NAME];
    return {
      mode: this.mode,
      configAllowlist: [...this.config.security.allowedOrigins],
      configAllowAny: this.config.security.allowAnyOrigin ?? null,
      globalBridgeClobbered: bridge != null && bridge !== this.config,
      bridgeTag: (bridge as HTMLElement | null)?.tagName ?? typeof bridge,
      protoAllowAny: (Object.prototype as unknown as Record<string, unknown>).allowAnyOrigin ?? null,
      templateEscaping: 'none-raw-innerHTML',
      roleMutableByMessage: true,
      classifyKey,
    };
  }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}
