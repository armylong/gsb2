/** 把地址解析得到的类型化覆盖项应用到演示状态（安全/漏洞策略的返回值都走这里，
 *  但漏洞策略返回的嵌套垃圾字段已在策略内部被丢弃，只保留标量已知字段）。 */
import type { AddressOverrides } from '../shared/types';
import type { DemoState } from './state';

export function applyOverridesToState(state: DemoState, o: AddressOverrides): void {
  if (typeof o.theme === 'string' && ['fresh', 'warm', 'dark'].includes(o.theme)) {
    document.body.dataset.theme = o.theme;
  }
  if (o.q !== undefined) state.setQuery(o.q);
  if (o.stall) state.selectStall(o.stall);
  // 先切摊位再写备注/标语，确保写入当前（或指定）价签
  if (o.note !== undefined) state.applyPatch(state.selectedId, { note: o.note });
  if (o.slogan !== undefined) state.applyPatch(state.selectedId, { slogan: o.slogan });
}
