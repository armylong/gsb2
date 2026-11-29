import type {
  CardOutcome,
  CardSourceView,
  DraftState,
  Occurrence,
  OccurrenceReason,
  RetentionKind,
} from './types';
import type { IndexedTextbook } from './data';
import { cardRetention, evaluateDraft, retentionRules } from './selection';

export function sourcePath(o: Occurrence): string {
  return `${o.courseShort} › ${o.chapterTitle} › ${o.sectionTitle}`;
}

export function sourcePathLong(o: Occurrence): string {
  return `${o.courseTitle} / ${o.chapterTitle} / ${o.sectionTitle}`;
}

export function reasonLabel(reason: OccurrenceReason): string {
  switch (reason.type) {
    case 'chapter-rule':
      return '随整章勾选';
    case 'pick':
      if (reason.pick.kind === 'search') return `搜索「${reason.pick.query ?? ''}」命中保留`;
      if (reason.pick.kind === 'all') return '批量勾选保留';
      return '单独勾选';
    case 'card-excluded':
      return '单独取消';
    case 'section-excluded':
      return '所在小节整节排除';
    case 'not-selected':
      return '未选中';
  }
}

export function retentionLabel(kind: RetentionKind): string {
  return kind === 'follow' ? '整章跟随' : '固定清单';
}

export function retentionDescription(kind: RetentionKind, hasExcluded: boolean): string {
  if (kind === 'follow') {
    return hasExcluded
      ? '本章以后追加的卡片会自动进入清单；被排除的小节除外。'
      : '本章以后追加的卡片会自动进入清单，无需重新勾选。';
  }
  return '只发送现在清单里的图；本章以后追加的卡片不会自动进入清单。';
}

export interface ExportOptions {
  draftName: string;
  version: number;
  staleCount?: number;
  exportedAt?: Date;
}

function dateText(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function sourcesBlock(sources: CardSourceView[], empty: string): string {
  if (sources.length === 0) return `- ${empty}\n`;
  return sources
    .map((s) => {
      const badge = s.included ? '' : `（${reasonLabel(s.reason)}）`;
      return `  - ${sourcePath(s.occurrence)}${badge}`;
    })
    .join('\n') + '\n';
}

function cardSection(
  index: number,
  card: CardOutcome,
  indexed: IndexedTextbook,
  draft: DraftState,
): string {
  const kind = cardRetention(card, indexed, draft);
  const excludedRuleSections = card.includedSources.some(
    (s) => s.reason.type === 'chapter-rule' && draft.sectionExclusions[s.occurrence.sectionKey],
  );
  const keep = `### ${index + 1}. ${card.card.title}（${card.card.kind}${(card.card.fromVersion ?? 1) > 1 ? ' · 本版新增' : ''}）\n`;
  const sources =
    `**保留的来源**\n` +
    sourcesBlock(card.includedSources, '无') +
    `\n**未采用的引用位置**\n` +
    sourcesBlock(card.excludedSources, '无') +
    `\n**以后多一张会不会跟发**：${retentionLabel(kind)} —— ${retentionDescription(kind, excludedRuleSections)}\n`;
  return keep + '\n' + sources;
}

export function buildExportMarkdown(
  indexed: IndexedTextbook,
  draft: DraftState,
  options: ExportOptions,
): string {
  const result = evaluateDraft(indexed, draft);
  const rules = retentionRules(indexed, draft);
  const now = options.exportedAt ?? new Date();
  const lines: string[] = [];

  lines.push('# 科学课学习材料 · 发送清单');
  lines.push('');
  lines.push(`- 草稿：${options.draftName}`);
  lines.push(`- 课本版本：v${options.version}${options.version > 1 ? '（含后来追加的卡片与小节）' : '（原始版本）'}`);
  lines.push(`- 导出时间：${dateText(now)}`);
  lines.push(`- 需要发送：**${result.includedCardCount} 张图**，覆盖 ${result.selectedOccurrenceCount} 处引用位置`);
  lines.push(`- 已从清单排除：${result.excludedOccurrenceCount} 处引用位置`);
  if (options.staleCount && options.staleCount > 0) {
    lines.push(`- 另有 ${options.staleCount} 处选择属于另一课本版本，本次清单不包含，切换版本可恢复`);
  }
  lines.push('');
  lines.push('> 同一张图在多个课程或小节出现时只发送一次；下方列出它的全部引用位置。');
  lines.push('');
  lines.push('## 一、要发送的图片');
  lines.push('');
  if (result.includedCards.length === 0) {
    lines.push('_当前草稿还没有被选中的图片。_');
    lines.push('');
  } else {
    result.includedCards.forEach((card, i) => {
      lines.push(cardSection(i, card, indexed, draft));
    });
  }

  lines.push('## 二、维持选择的规则（老师请留意）');
  lines.push('');
  if (rules.length === 0) {
    lines.push('_当前没有对任何章节或卡片做出选择。_');
  } else {
    lines.push('以后课本追加新卡时，下面标为「整章跟随」的章节会自动把新卡加入清单；标为「固定清单」的章节不会。');
    lines.push('');
    rules.forEach((rule) => {
      lines.push(`### ${rule.courseTitle} · ${rule.chapterTitle}`);
      lines.push('');
      lines.push(
        `- 规则：**${retentionLabel(rule.kind)}** —— ${
          rule.kind === 'follow'
            ? '以后追加到本章的卡片会自动发送。'
            : '只发送当前清单，以后追加的卡片不会自动发送。'
        }`,
      );
      if (rule.excludedSections.length > 0) {
        lines.push(`- 整节排除（新卡落在这些小节也不会发送）：${rule.excludedSections.join('、')}`);
      }
      if (rule.clearedSections.length > 0) {
        lines.push(`- 逐处取消（仍是整章跟随，但这些小节现有的图不发）：${rule.clearedSections.join('、')}`);
      }
      rule.notes
        .filter((note: string) => !note.startsWith('排除小节'))
        .forEach((note: string) => lines.push(`- ${note}`));
      if (rule.kind === 'fixed' && rule.pickedCardTitles.length > 0) {
        const shown = rule.pickedCardTitles.slice(0, 6).join('、');
        const more = rule.pickedCardTitles.length > 6 ? ` 等 ${rule.pickedCardTitles.length} 张` : '';
        lines.push(`- 当前固定包含：${shown}${more}`);
      }
      lines.push('');
    });
  }
  lines.push('---');
  lines.push('');
  lines.push('_本清单由本地材料选择台生成；数据全部为演示用的假章节与假卡片。_');
  return lines.join('\n');
}
