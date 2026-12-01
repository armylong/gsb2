// 节选导出：只针对选中章节做一次独立编号，产出 Markdown 讲义与“资料携带情况”。
// 该计算完全不触碰主稿状态，主稿显示编号不受影响。

import type { DocState, Section } from '../types';
import {
  computeNumbering,
  formatRefEntry,
  type NumberingResult,
} from './numbering';

export interface ExportCarriedRef {
  number: number;
  title: string;
  author: string;
  edition: string;
  refId: string;
}

export interface ExportBundle {
  markdown: string;
  result: NumberingResult;
  selectedSections: Section[];
  /** 选中章节实际引用到、会带入导出书目的资料（按导出编号排序）。 */
  carried: ExportCarriedRef[];
  /** 主稿资料表中存在、但选中章节没有引用的资料——不会被带出去。 */
  leftBehind: DocState['refs'];
  /** 选中章节里仍指向已删除资料的断链引用。 */
  missing: NumberingResult['missing'];
  /** 选中章节里出现的引用实例总数。 */
  itemCount: number;
}

function paragraphToMarkdown(paragraph: Section['paragraphs'][number], result: NumberingResult): string {
  let out = '';
  for (const seg of paragraph.segments) {
    if (seg.kind === 'text') {
      out += seg.text;
      continue;
    }
    const view = result.groups.get(seg.id);
    if (!view) {
      // 理论上不会发生：导出结果由同一批章节计算。
      out += `[?]`;
      continue;
    }
    const parts: string[] = [];
    if (view.label) parts.push(view.label);
    for (const item of view.items) {
      if (item.missing) {
        const name = item.entry ? `《${item.entry.title}》` : item.rawRefId;
        parts.push(`资料缺失:${name}`);
      }
    }
    out += `[${parts.join('；')}]`;
  }
  return out.trim();
}

export function buildExport(doc: DocState, selectedSectionIds: ReadonlySet<string>): ExportBundle {
  // 保持主稿中的章节顺序；勾选顺序不影响导出顺序。
  const selectedSections = doc.sections.filter((s) => selectedSectionIds.has(s.id));
  const result = computeNumbering({
    sections: selectedSections,
    refs: doc.refs,
    deletedRefs: doc.deletedRefs,
    merges: doc.merges,
  });

  const carried: ExportCarriedRef[] = result.numbered.map((nr) => ({
    number: nr.number,
    refId: nr.refId,
    title: nr.entry.title,
    author: nr.entry.author,
    edition: nr.entry.edition,
  }));

  const carriedCanonical = new Set(result.numberByRef.keys());
  const leftBehind = doc.refs.filter((r) => !carriedCanonical.has(r.id));
  const missing = result.missing;
  const itemCount = result.totalItems;

  const date = new Date();
  const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;

  const lines: string[] = [];
  lines.push('# 讲义节选（独立导出）');
  lines.push('');
  lines.push(`> 导出时间：${dateStr}　选入章节：${selectedSections.map((s) => s.title.replace(/^第.+?节　/, '')).join('、')}`);
  lines.push('> 本讲义的参考编号按所选章节中首次出现的顺序重新计算，与主稿编号互不影响。');
  if (missing.length > 0) {
    lines.push(`> 警告：本节选包含 ${missing.length} 处指向已删除资料的引用，已在文中标注“资料缺失”。`);
  }
  lines.push('');

  for (const section of selectedSections) {
    lines.push(`## ${section.title}`);
    lines.push('');
    for (const paragraph of section.paragraphs) {
      const text = paragraphToMarkdown(paragraph, result);
      if (text) {
        lines.push(text);
        lines.push('');
      }
    }
  }

  lines.push('## 参考资料');
  lines.push('');
  if (result.numbered.length === 0) {
    lines.push('（所选章节中没有可编号的资料引用。）');
  } else {
    for (const nr of result.numbered) {
      lines.push(formatRefEntry(nr.entry, nr.number));
    }
  }
  lines.push('');

  if (leftBehind.length > 0) {
    lines.push('<!-- 未带入本节选的主稿资料：');
    for (const r of leftBehind) lines.push(`- ${r.id} ${r.author}：《${r.title}》${r.edition}`);
    lines.push('-->');
    lines.push('');
  }

  return { markdown: lines.join('\n'), result, selectedSections, carried, leftBehind, missing, itemCount };
}

export function downloadMarkdown(filename: string, markdown: string): void {
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 落到下面的 execCommand 兜底。
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
