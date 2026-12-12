// 复核链接编解码。hash 格式：
//   #v=1&l=0&voy=1&i=125558            实时视图（不固化版本）
//   #v=2&l=0&voy=1&i=125558&p=<json>   固定视图（固化全线段版本表）
import type { PinnedSnapshot, Selection } from '../types';

export interface HashState {
  mode: 'live' | 'pinned';
  selection: Selection;
  pinned: PinnedSnapshot | null;
}

export function encodeSelection(sel: Selection): string {
  return `#v=1&l=${sel.line}&voy=${sel.voyage}&i=${sel.index}`;
}

export function encodePinned(sel: Selection, pinned: PinnedSnapshot): string {
  return `#v=2&l=${sel.line}&voy=${sel.voyage}&i=${sel.index}&p=${encodeURIComponent(JSON.stringify(pinned))}`;
}

export function decodeHash(): HashState | null {
  const raw = location.hash;
  if (!raw || raw.length < 2) return null;
  const params = new URLSearchParams(raw.slice(1));
  const line = Number(params.get('l'));
  const voyage = Number(params.get('voy'));
  const index = Number(params.get('i'));
  if (!Number.isFinite(line) || !Number.isFinite(voyage) || !Number.isFinite(index)) return null;
  const selection: Selection = { line, voyage, index };
  if (params.get('v') === '2' && params.get('p')) {
    try {
      const pinned = JSON.parse(decodeURIComponent(params.get('p')!)) as PinnedSnapshot;
      if (!Array.isArray(pinned.versionsB64)) return null;
      return { mode: 'pinned', selection, pinned };
    } catch {
      return null;
    }
  }
  return { mode: 'live', selection, pinned: null };
}
