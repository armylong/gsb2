import type { Board, Group, Item, ItemPatch, GroupPatch, PartialItem } from '../types';
import { clone } from './clone';

export function findBoard(boards: Board[], id: string): Board | undefined {
  return boards.find((b) => b.id === id);
}

export function insertAt<T>(arr: T[], item: T, index: number): void {
  const i = Math.max(0, Math.min(arr.length, index));
  arr.splice(i, 0, item);
}

export function updateItem(item: Item, patch: PartialItem): void {
  Object.assign(item, patch);
}

export function applyItemPatch(boards: Board[], patch: ItemPatch, dir: 'forward' | 'reverse'): void {
  const board = findBoard(boards, patch.boardId);
  if (!board) return;
  switch (patch.t) {
    case 'add': {
      if (dir === 'forward') {
        if (!board.items.some((i) => i.id === patch.item.id)) {
          insertAt(board.items, clone(patch.item), patch.index);
        }
      } else {
        board.items = board.items.filter((i) => i.id !== patch.item.id);
      }
      break;
    }
    case 'remove': {
      if (dir === 'forward') {
        board.items = board.items.filter((i) => i.id !== patch.item.id);
      } else {
        if (!board.items.some((i) => i.id === patch.item.id)) {
          insertAt(board.items, clone(patch.item), patch.index);
        }
      }
      break;
    }
    case 'update': {
      const item = board.items.find((i) => i.id === patch.itemId);
      if (!item) break;
      updateItem(item, dir === 'forward' ? patch.after : patch.before);
      break;
    }
    case 'reorder': {
      const from = board.items.findIndex((i) => i.id === patch.itemId);
      if (from < 0) break;
      const [item] = board.items.splice(from, 1);
      insertAt(board.items, item, dir === 'forward' ? patch.after : patch.before);
      break;
    }
    case 'reorder-all': {
      const order = dir === 'forward' ? patch.after : patch.before;
      const byId = new Map(board.items.map((i) => [i.id, i]));
      const next = order.map((id) => byId.get(id)).filter((i): i is Item => !!i);
      // Keep any items missing from the order list (safety for stale patches).
      for (const item of board.items) if (!order.includes(item.id)) next.push(item);
      board.items = next;
      break;
    }
  }
}

export function applyGroupPatch(groups: Group[], patch: GroupPatch, dir: 'forward' | 'reverse'): void {
  switch (patch.t) {
    case 'addGroup': {
      if (dir === 'forward') {
        if (!groups.some((g) => g.id === patch.group.id)) groups.push(clone(patch.group));
      } else {
        const idx = groups.findIndex((g) => g.id === patch.group.id);
        if (idx >= 0) groups.splice(idx, 1);
      }
      break;
    }
    case 'removeGroup': {
      if (dir === 'forward') {
        const idx = groups.findIndex((g) => g.id === patch.group.id);
        if (idx >= 0) groups.splice(idx, 1);
      } else if (!groups.some((g) => g.id === patch.group.id)) {
        groups.push(clone(patch.group));
      }
      break;
    }
    case 'updateGroup': {
      const g = groups.find((x) => x.id === patch.groupId);
      if (g) Object.assign(g, dir === 'forward' ? patch.after : patch.before);
      break;
    }
  }
}

export function applyItemPatches(
  boards: Board[],
  patches: ItemPatch[],
  dir: 'forward' | 'reverse',
): void {
  // Structural order fixes always run last so that adds/removes, whose indexes
  // are recorded against the original ordering, cannot leave a scrambled list.
  const reorders = patches.filter((p) => p.t === 'reorder-all');
  const rest = patches.filter((p) => p.t !== 'reorder-all');
  const ordered = dir === 'forward' ? rest : [...rest].reverse();
  for (const p of ordered) applyItemPatch(boards, p, dir);
  const orderList = dir === 'forward' ? reorders : [...reorders].reverse();
  for (const p of orderList) applyItemPatch(boards, p, dir);
}

export function applyGroupPatches(
  groups: Group[],
  patches: GroupPatch[],
  dir: 'forward' | 'reverse',
): void {
  const ordered = dir === 'forward' ? patches : [...patches].reverse();
  for (const p of ordered) applyGroupPatch(groups, p, dir);
}

export function reverseItemPatch(p: ItemPatch): ItemPatch {
  switch (p.t) {
    case 'add':
      return { t: 'remove', boardId: p.boardId, item: p.item, index: p.index };
    case 'remove':
      return { t: 'add', boardId: p.boardId, item: p.item, index: p.index };
    case 'update':
      return { t: 'update', boardId: p.boardId, itemId: p.itemId, before: p.after, after: p.before };
    case 'reorder':
      return { t: 'reorder', boardId: p.boardId, itemId: p.itemId, before: p.after, after: p.before };
    case 'reorder-all':
      return { t: 'reorder-all', boardId: p.boardId, before: p.after, after: p.before };
  }
}

export function reverseGroupPatch(p: GroupPatch): GroupPatch {
  switch (p.t) {
    case 'addGroup':
      return { t: 'removeGroup', group: p.group };
    case 'removeGroup':
      return { t: 'addGroup', group: p.group };
    case 'updateGroup':
      return { t: 'updateGroup', groupId: p.groupId, before: p.after, after: p.before };
  }
}
