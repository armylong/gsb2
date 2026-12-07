import type {
  Baseline,
  Block,
  CollapseBlock,
  DiffEntry,
  Doc,
  DocWarning,
  HeadingBlock,
  ParagraphBlock,
  Region,
} from './types';

export interface FlatHeading extends HeadingBlock {
  collapseId?: string;
}

/** 按文档顺序拍平所有标题（含折叠区内的），可按区域过滤 */
export function flattenHeadings(doc: Doc, region?: Region): FlatHeading[] {
  const out: FlatHeading[] = [];
  for (const b of doc.blocks) {
    if (region && b.region !== region) continue;
    if (b.kind === 'heading') out.push(b);
    else if (b.kind === 'collapse') {
      for (const c of b.children) {
        if (c.kind === 'heading') out.push({ ...c, collapseId: b.id });
      }
    }
  }
  return out;
}

type ContainerItem = ParagraphBlock | HeadingBlock | CollapseBlock;

/** 校验：跳层级 / 同名标题 / 缺失正文 */
export function validateDoc(doc: Doc): DocWarning[] {
  const warnings: DocWarning[] = [];

  // 1) 跳层级：按区域分别沿阅读顺序检查
  for (const region of ['main', 'sidebar'] as Region[]) {
    const hs = flattenHeadings(doc, region);
    let prev = 0;
    hs.forEach((h, i) => {
      if (i > 0 && h.outlineLevel > prev + 1) {
        warnings.push({
          id: `skip-${h.id}`,
          kind: 'skip',
          headingIds: [h.id],
          message: `「${h.text}」提纲层级从 H${prev} 直接跳到 H${h.outlineLevel}（${region === 'main' ? '正文' : '侧栏'}）`,
        });
      }
      prev = h.outlineLevel;
    });
  }

  // 2) 同名标题
  const byText = new Map<string, FlatHeading[]>();
  for (const h of flattenHeadings(doc)) {
    const arr = byText.get(h.text) ?? [];
    arr.push(h);
    byText.set(h.text, arr);
  }
  for (const [text, arr] of byText) {
    if (arr.length > 1) {
      warnings.push({
        id: `dup-${text}`,
        kind: 'duplicate',
        headingIds: arr.map((a) => a.id),
        message: `「${text}」出现 ${arr.length} 次，同名标题`,
      });
    }
  }

  // 3) 缺失正文：标题之后到下一个标题/折叠区/容器结束之间没有任何段落
  const checkContainer = (items: ReadonlyArray<ContainerItem>, label: string) => {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind !== 'heading') continue;
      let hasBody = false;
      for (let j = i + 1; j < items.length; j++) {
        const nx = items[j];
        if (nx.kind === 'heading' || nx.kind === 'collapse') break;
        if (nx.kind === 'paragraph') {
          hasBody = true;
          break;
        }
      }
      if (!hasBody) {
        warnings.push({
          id: `empty-${it.id}`,
          kind: 'empty',
          headingIds: [it.id],
          message: `「${it.text}」下面缺失正文（${label}）`,
        });
      }
    }
  };
  checkContainer(doc.blocks.filter((b) => b.region === 'main'), '正文');
  for (const b of doc.blocks) {
    if (b.kind === 'collapse') checkContainer(b.children, `折叠区「${b.title}」`);
  }

  return warnings;
}

/** 某标题在提纲树中“带动”的后续小节：层级更深、直到遇到同级或更高级标题为止 */
export function affectedAfter(doc: Doc, headingId: string): string[] {
  const all = flattenHeadings(doc);
  const target = all.find((h) => h.id === headingId);
  if (!target) return [];
  const hs = flattenHeadings(doc, target.region);
  const i = hs.findIndex((h) => h.id === headingId);
  if (i < 0) return [];
  const lvl = hs[i].outlineLevel;
  const out: string[] = [];
  for (let k = i + 1; k < hs.length; k++) {
    if (hs[k].outlineLevel <= lvl) break;
    out.push(hs[k].id);
  }
  return out;
}

/** 与基准对照：按稳定 id 匹配，因此插入同名标题不会顶掉原条目 */
export function diffBaseline(base: Baseline, doc: Doc): DiffEntry[] {
  const cur = flattenHeadings(doc);
  const curMap = new Map(cur.map((h) => [h.id, h]));
  const baseMap = new Map(base.headings.map((h) => [h.id, h]));
  const out: DiffEntry[] = [];
  for (const b of base.headings) {
    const c = curMap.get(b.id);
    if (!c) {
      out.push({ id: b.id, text: b.text, status: 'removed' });
    } else {
      const changes: string[] = [];
      if (c.text !== b.text) changes.push(`文字「${b.text}」→「${c.text}」`);
      if (c.fontSize !== b.fontSize) changes.push(`字号 ${b.fontSize}→${c.fontSize}px`);
      if (c.outlineLevel !== b.outlineLevel) changes.push(`层级 H${b.outlineLevel}→H${c.outlineLevel}`);
      out.push({ id: b.id, text: c.text, status: changes.length ? 'changed' : 'same', changes });
    }
  }
  for (const c of cur) {
    if (!baseMap.has(c.id)) out.push({ id: c.id, text: c.text, status: 'added' });
  }
  return out;
}

export function blocksOf(doc: Doc, region: Region): Block[] {
  return doc.blocks.filter((b) => b.region === region);
}
