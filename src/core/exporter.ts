import type { ChronicleState } from './types';
import { analyzeRelations } from './graph';
import { formatDating, formatOrdinalRange, ordinalToCivil } from './dates';

/** 导出文件格式版本，读回时按版本迁移 */
export const EXPORT_VERSION = 1;

export interface ChronicleFile {
  format: 'oral-chronicle';
  version: number;
  exportedAt: string;
  state: ChronicleState;
}

/** 完整 JSON 导出：逐字保留原始精度（PartialDate 的 undefined 字段不补全）与选中事件 */
export function exportJson(state: ChronicleState): string {
  const file: ChronicleFile = {
    format: 'oral-chronicle',
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    state,
  };
  return JSON.stringify(file, null, 2);
}

export function parseChronicleFile(text: string): ChronicleState {
  const parsed = JSON.parse(text) as Partial<ChronicleFile>;
  if (parsed.format !== 'oral-chronicle' || !parsed.state) {
    throw new Error('文件不是本工具导出的年表（缺少 oral-chronicle 标识）');
  }
  const s = parsed.state;
  if (!Array.isArray(s.events) || !Array.isArray(s.sources) || !Array.isArray(s.relations)) {
    throw new Error('年表文件结构不完整');
  }
  return {
    events: s.events,
    sources: s.sources,
    relations: s.relations,
    selectedIds: Array.isArray(s.selectedIds) ? s.selectedIds : [],
  };
}

/** 带依据的可读年表（Markdown）：每条事件都列出允许范围、原始精度写法与资料出处 */
export function exportMarkdown(state: ChronicleState): string {
  const analysis = analyzeRelations(state.events, state.relations);
  const sourceTitle = (id: string): string => state.sources.find((s) => s.id === id)?.title ?? id;
  const relationText = (relId: string): string => {
    const r = state.relations.find((x) => x.id === relId);
    if (!r) return relId;
    const a = state.events.find((e) => e.id === r.before)?.title ?? r.before;
    const b = state.events.find((e) => e.id === r.after)?.title ?? r.after;
    return `${a} 早于 ${b}${r.note ? `（${r.note}）` : ''}`;
  };

  const lines: string[] = [];
  lines.push('# 口述史年表（带依据）');
  lines.push('');
  lines.push(`> 导出时间：${new Date().toLocaleString('zh-CN')}`);
  lines.push('> 说明：「原始记载」保留资料的纪年精度；「允许范围」是经先后关系收紧后的结果。');
  lines.push('');

  const anchored = state.events.filter((e) => {
    const a = analysis.byId[e.id];
    return a.derivedLow !== null || a.derivedHigh !== null;
  });
  const undated = state.events.filter((e) => {
    const a = analysis.byId[e.id];
    return a.derivedLow === null && a.derivedHigh === null;
  });

  anchored
    .sort((x, y) => {
      const ax = analysis.byId[x.id];
      const ay = analysis.byId[y.id];
      return (ax.derivedLow ?? ax.derivedHigh ?? 0) - (ay.derivedLow ?? ay.derivedHigh ?? 0);
    })
    .forEach((e) => {
      const a = analysis.byId[e.id];
      const marker = state.selectedIds.includes(e.id) ? ' ✅（已选中）' : '';
      lines.push(`## ${e.title}${marker}`);
      if (e.people.length) lines.push(`- 涉及人物：${e.people.join('、')}`);
      lines.push(`- 原始记载：${formatDating(e.dating)}`);
      lines.push(`- 允许范围：${formatOrdinalRange(a.derivedLow, a.derivedHigh)}`);
      if (a.lowFromRelations.length || a.highFromRelations.length) {
        const refs = [...new Set([...a.lowFromRelations, ...a.highFromRelations])].map(relationText);
        lines.push(`- 范围收紧依据：${refs.join('；')}`);
      }
      if (a.inCycle) lines.push('- ⚠️ 该事件处于循环矛盾的关系链中，允许范围不可信');
      if (a.infeasible) lines.push('- ⚠️ 允许范围上下界颠倒，现有资料互不相容');
      const cites = state.sources
        .filter((s) => s.citations.some((c) => c.eventId === e.id))
        .map((s) => {
          const q = s.citations.find((c) => c.eventId === e.id)!;
          return `  - 《${s.title}》（${s.informant}）：「${q.quote}」`;
        });
      if (cites.length) {
        lines.push('- 资料依据：');
        lines.push(...cites);
      }
      if (e.sourceIds.length) lines.push(`- 关联资料：${e.sourceIds.map(sourceTitle).join('、')}`);
      lines.push('');
    });

  if (undated.length) {
    lines.push('## 年份无考事件（未在时间线上定位）');
    undated.forEach((e) => {
      const a = analysis.byId[e.id];
      lines.push(
        `- ${e.title}：${formatDating(e.dating)}${a.inCycle ? '；⚠️ 处于循环矛盾链' : ''}${
          state.selectedIds.includes(e.id) ? '；✅（已选中）' : ''
        }`
      );
      const cites = state.sources.filter((s) => s.citations.some((c) => c.eventId === e.id));
      cites.forEach((s) => lines.push(`  - 见《${s.title}》`));
    });
    lines.push('');
  }

  if (state.relations.length) {
    lines.push('## 先后关系一览');
    state.relations.forEach((r) => {
      lines.push(`- ${relationText(r.id)}${r.sourceId ? `，出处：${sourceTitle(r.sourceId)}` : ''}`);
    });
    lines.push('');
  }
  if (analysis.cycles.length) {
    lines.push('## 循环矛盾');
    analysis.cycles.forEach((c) => {
      const names = c.map((id) => state.events.find((e) => e.id === id)?.title ?? id);
      lines.push(`- ${names.join(' → ')} →（回到起点）`);
    });
  }
  return lines.join('\n');
}

/** 供时间线/测试使用：事件在允许范围内的代表性序数日（仅用于排序，不写回数据） */
export function representativeOrdinal(
  low: number | null,
  high: number | null
): number | null {
  if (low !== null && high !== null) return Math.round((low + high) / 2);
  return low ?? high;
}

export function ordinalLabel(ord: number): string {
  const c = ordinalToCivil(ord);
  return `${c.year}-${String(c.month).padStart(2, '0')}-${String(c.day).padStart(2, '0')}`;
}
