export { ReferenceIndex } from './engine.ts';
export type { EngineOptions } from './engine.ts';
export { isQualified, parseQualified } from './engine.ts';
export { Utf8LineSplitter } from './utf8.ts';
export type { RawLine, IncompleteTail } from './utf8.ts';
export { LineTokenizer, ParseError } from './tokenizer.ts';
export * from './types.ts';

import { ReferenceIndex } from './engine.ts';
import type { EngineEvent, RefView, TargetKey } from './types.ts';

/**
 * 便利 sink：保存已确认引用，支持显式重定向后刷新链路，
 * 同时保留每个引用的原始去向（originalTargetKey）。
 *
 * 该 sink 占用的内存属于「调用方保存的结果」，不计入引擎工作内存。
 */
export class CollectingSink {
  readonly refs = new Map<number, RefView>();
  readonly events: EngineEvent[] = [];
  private index: ReferenceIndex | null;

  constructor(index: ReferenceIndex | null = null) {
    this.index = index;
  }

  /** 构造后绑定引擎（sink 与引擎存在循环引用时使用） */
  attach(index: ReferenceIndex): void {
    this.index = index;
  }

  readonly handle = (e: EngineEvent): void => {
    this.events.push(e);
    if (e.type === 'ref-emitted') {
      this.refs.set(e.ref.id, { ...e.ref });
    } else if (e.type === 'ref-updated') {
      const prev = this.refs.get(e.ref.id);
      const merged: RefView = { ...e.ref };
      if (prev?.targetKey && e.ref.targetKey && prev.targetKey !== e.ref.targetKey) {
        merged.originalTargetKey = prev.targetKey;
      }
      this.refs.set(e.ref.id, merged);
    } else if (e.type === 'redirect-added') {
      // 显式重定向：已确认引用的 targetKey 永不变写，只刷新链路视图与终态
      if (!this.index) return;
      for (const ref of this.refs.values()) {
        if (!ref.targetKey) continue;
        const walk = this.index.walkChain(ref.targetKey);
        ref.chain = walk.hops;
        if (walk.kind === 'cycle') {
          ref.status = 'cycle';
          ref.cycle = walk.cycle;
          delete ref.reason;
        } else if (walk.kind === 'broken') {
          ref.status = 'missing';
          ref.reason = `redirect-target-missing: ${walk.missingHop}`;
        } else {
          ref.status = 'resolved';
          delete ref.cycle;
          delete ref.reason;
        }
      }
    }
  };

  /** 某引用的最终唯一目标（重定向链末端） */
  terminalOf(refId: number): TargetKey | null {
    const ref = this.refs.get(refId);
    if (!ref?.targetKey || !this.index) return null;
    const walk = this.index.walkChain(ref.targetKey);
    return walk.kind === 'terminal' ? walk.terminal : null;
  }
}
