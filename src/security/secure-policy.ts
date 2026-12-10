/**
 * 安全加固策略（默认模式）：全部使用 secure-guard 中的严格防线。
 * 本文件不包含任何脆弱 sink。
 */
import { tagCardInnerHtml } from '../shared/tag-template';
import { stallById } from '../shared/data';
import { secureEscape } from './secure-guard';
import {
  SECURE_ORIGIN_SET,
  isSecureOrigin,
  parseStrictAddress,
  scanDanger,
  validateRedirect,
  validateWireMessage,
} from './secure-guard';
import type { Policy, NavSink } from './policy';
import type { SecurityLogStore } from '../shared/logger';
import type { AddressOverrides, MessageContext, MessageOutcome, TagView, WireMessage } from '../shared/types';
import { PROTOCOL_NAME } from '../shared/types';
import { vectorIdOf } from './policy';

export class SecurePolicy implements Policy {
  readonly mode = 'secure' as const;

  applyAddress(input: { search: string; hash: string }, log: SecurityLogStore, vectorId?: string): AddressOverrides {
    const result = parseStrictAddress(input, log, vectorId);
    const overrides = result.overrides;
    // 格式合法还不够：摊位必须真实存在于目录，防止 #/stall/S999 这类路由指向空数据
    if (overrides.stall && !stallById(overrides.stall)) {
      log.record({
        category: 'fragment',
        target: `stall=${overrides.stall}`,
        detail: `摊位标识 ${overrides.stall} 格式虽合法但不在摊位目录中，已忽略（不切换选中摊位）`,
        action: 'blocked',
        vectorId,
      });
      delete overrides.stall;
    }
    return overrides;
  }

  tagCardHtml(tag: TagView): string {
    return tagCardInnerHtml(tag, secureEscape);
  }

  navigate(target: string, log: SecurityLogStore, sink?: NavSink, vectorId?: string): boolean {
    const safe = validateRedirect(target);
    if (!safe) {
      log.record({
        category: 'protocol',
        target: target.length > 200 ? target.slice(0, 200) + '…' : target,
        detail: '安全模式：跳转目标未通过协议白名单（仅 http/https 同源与同站相对路径），导航已取消',
        action: 'blocked',
        vectorId,
      });
      return false;
    }
    (sink ?? window.location).assign(safe);
    return true;
  }

  originAllowed(origin: string): boolean {
    return isSecureOrigin(origin);
  }

  inspectContent(content: string, field: string, log: SecurityLogStore, vectorId?: string): void {
    const dangers = scanDanger(content);
    if (dangers.length > 0) {
      log.record({
        category: 'xss',
        target: `${field}=${content.length > 120 ? content.slice(0, 120) + '…' : content}`,
        detail: `模板内容检出危险结构（${dangers.join('、')}）：安全模板以 textContent/转义插值渲染，载荷仅以文本显示，脚本零执行`,
        action: 'escaped',
        vectorId,
      });
    }
  }

  handleMessage(event: MessageEvent, ctx: MessageContext, log: SecurityLogStore): MessageOutcome {
    const vid = vectorIdOf(event);
    const origin = event.origin;

    // 第一道关：来源精确匹配（不做 includes / 后缀 / 大小写宽松判断）
    if (!this.originAllowed(origin)) {
      log.record({
        category: 'origin',
        target: origin || '(空 origin)',
        detail: '安全模式：跨窗体消息来源不在精确白名单（同源部署 + 显式登记端口），消息已丢弃，不解析内容',
        action: 'rejected',
        vectorId: vid,
      });
      return { ok: false, reason: 'bad-origin', category: 'origin' };
    }

    // 第二道关：协议与结构、字段白名单
    const checked = validateWireMessage(event.data);
    if (!checked.ok) {
      log.record({
        category: checked.category,
        target: checked.target,
        detail: `安全模式消息校验失败（${checked.reason}）：${checked.detail}`,
        action: 'rejected',
        vectorId: vid,
      });
      return { ok: false, reason: checked.reason, category: checked.category };
    }

    const msg = checked.msg;

    switch (msg.type) {
      case 'CHILD_HELLO': {
        const tag = ctx.getTag(ctx.selectedId);
        if (tag) {
          const sync: WireMessage = {
            protocol: PROTOCOL_NAME, type: 'TAG_SYNC', from: 'main', ts: Date.now(),
            stallId: ctx.selectedId, tag,
          };
          ctx.broadcast?.(sync);
        }
        log.record({ category: 'info', target: 'CHILD_HELLO', detail: '合法子窗体上线握手，主窗体已推送当前价签（来源校验通过）', action: 'info', vectorId: vid });
        return { ok: true };
      }
      case 'TAG_REQUEST': {
        const stallId = msg.stallId ?? ctx.selectedId;
        const tag = ctx.getTag(stallId);
        if (tag) {
          ctx.broadcast?.({ protocol: PROTOCOL_NAME, type: 'TAG_SYNC', from: 'main', ts: Date.now(), stallId, tag });
        }
        log.record({ category: 'info', target: `TAG_REQUEST ${stallId}`, detail: '子窗体请求价签数据，已按白名单协议响应', action: 'info', vectorId: vid });
        return { ok: true };
      }
      case 'TAG_SYNC': {
        if (msg.tag) {
          const applied = ctx.applyPatch(msg.tag.stallId, pickTagFields(msg.tag));
          if (applied) {
            ctx.render();
            log.record({ category: 'info', target: `TAG_SYNC ${msg.tag.stallId}`, detail: '收到子窗体完整价签同步，字段经白名单校验后刷新', action: 'info', vectorId: vid });
          }
        }
        return { ok: true };
      }
      case 'TAG_UPDATE': {
        const stallId = msg.stallId!;
        const patch = msg.patch!;
        const applied = ctx.applyPatch(stallId, patch);
        if (!applied) {
          log.record({ category: 'message', target: stallId, detail: '目标摊位不存在，更新未应用', action: 'rejected', vectorId: vid });
          return { ok: false, reason: 'unknown-stall' };
        }
        ctx.render();
        const updated = ctx.getTag(stallId);
        if (updated) {
          ctx.broadcast?.({ protocol: PROTOCOL_NAME, type: 'TAG_SYNC', from: 'main', ts: Date.now(), stallId, tag: updated });
        }
        log.record({
          category: 'info',
          target: `TAG_UPDATE ${stallId}`,
          detail: `合法同源子窗体通信正常同步：${Object.keys(patch).join('、')} 已无损写入价签`,
          action: 'info',
          vectorId: vid,
        });
        return { ok: true };
      }
      case 'SEC_LOG': {
        // 子窗体转发的安全记录：只登记为信息，不据此修改任何状态
        const entry = msg.entry as { category?: string; target?: string; detail?: string; action?: string } | undefined;
        log.record({
          category: 'info',
          target: `[子窗体上报] ${entry?.target ?? 'security-event'}`,
          detail: entry?.detail ?? '子窗体安全事件',
          action: 'info',
          vectorId: vid,
        });
        return { ok: true };
      }
      default:
        return { ok: false, reason: 'unhandled-type' };
    }
  }

  inspect(): Record<string, unknown> {
    return {
      mode: this.mode,
      originSet: Array.from(SECURE_ORIGIN_SET),
      templateEscaping: 'html-escape',
      configMerge: 'none-schema-only',
      roleMutableByMessage: false,
    };
  }
}

/** 从完整 TagView 中挑出可写字段（安全模式双保险） */
function pickTagFields(tag: TagView) {
  return {
    product: tag.product,
    price: tag.price,
    unit: tag.unit,
    origin: tag.origin,
    note: tag.note,
    slogan: tag.slogan,
  };
}
