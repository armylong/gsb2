import type { Child, Dir, Node } from './types';
import { collectPaneIds, genId } from './layout';

/** 可序列化的布局记录（只含结构，不含组件状态） */
export type SavedNode =
  | { kind: 'pane'; paneId: string }
  | { kind: 'split'; dir: Dir; children: SavedChild[] };

export interface SavedChild {
  size: number;
  savedSize: number;
  collapsed: boolean;
  node: SavedNode;
}

export function serialize(root: Node): SavedNode {
  if (root.kind === 'pane') return { kind: 'pane', paneId: root.paneId };
  return {
    kind: 'split',
    dir: root.dir,
    children: root.children.map((c) => ({
      size: c.size,
      savedSize: c.savedSize,
      collapsed: c.collapsed,
      node: serialize(c.node),
    })),
  };
}

const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;

/**
 * 反序列化并容错：
 * - 记录里含已删除的格子 → 丢弃该分支；
 * - split 只剩一个有效子 → 提升该子，避免出现单格分组；
 * - 全部无效 → 返回 null，由调用方回退默认布局。
 */
export function deserialize(saved: SavedNode, known: ReadonlySet<string>): Node | null {
  if (!saved || typeof saved !== 'object') return null;
  if (saved.kind === 'pane') {
    if (!known.has(saved.paneId)) return null;
    return { kind: 'pane', id: genId(), paneId: saved.paneId };
  }
  const rawChildren = Array.isArray(saved.children) ? saved.children : [];
  const children: Child[] = [];
  for (const c of rawChildren) {
    const node = deserialize(c.node, known);
    if (node) {
      children.push({
        node,
        size: num(c.size, 1),
        savedSize: num(c.savedSize, num(c.size, 1)),
        collapsed: c.collapsed === true,
      });
    }
  }
  if (children.length === 0) return null;
  if (children.length === 1) return children[0].node;
  return {
    kind: 'split',
    id: genId(),
    dir: saved.dir === 'column' ? 'column' : 'row',
    children,
  };
}

/**
 * 恢复后把记录里没写到的（后来新增的）格子补到根部分组末尾，
 * 保证它们有一个可见落点而不是悄悄丢失。
 */
export function mergeMissing(root: Node, allPaneIds: string[]): { root: Node; added: string[] } {
  const present = new Set(collectPaneIds(root));
  const missing = allPaneIds.filter((id) => !present.has(id));
  if (missing.length === 0) return { root, added: [] };
  const mk = (paneId: string): Child => ({
    node: { kind: 'pane', id: genId(), paneId },
    size: 1,
    savedSize: 1,
    collapsed: false,
  });
  if (root.kind === 'split') {
    return { root: { ...root, children: [...root.children, ...missing.map(mk)] }, added: missing };
  }
  return {
    root: {
      kind: 'split',
      id: genId(),
      dir: 'row',
      children: [{ node: root, size: 2, savedSize: 2, collapsed: false }, ...missing.map(mk)],
    },
    added: missing,
  };
}
