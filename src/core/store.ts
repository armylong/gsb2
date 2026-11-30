import type { CardGroup } from './types';

// 决定只按「卡片 id + 两版本内容哈希」记忆:
// 换包回来,只有卡片内容逐字没变、且当时已确认的决定才会沿用。
export interface StoredDecision {
  selection: 'A' | 'B' | 'both';
  rationale: string;
  hashes: string[];
}

const STORAGE_KEY = 'paper-merge-decisions-v1';

type DecisionMap = Record<string, StoredDecision>;

function readAll(): DecisionMap {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as DecisionMap;
  } catch {
    return {};
  }
}

function writeAll(map: DecisionMap): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
}

function hashKey(group: CardGroup): string {
  return [...group.variants.map((v) => v.hash)].sort().join('|');
}

/** 重新建组后,把已确认且内容哈希未变的决定套回来 */
export function restoreDecisions(groups: CardGroup[]): { restored: number } {
  const all = readAll();
  let restored = 0;
  for (const group of groups) {
    const stored = all[group.id];
    if (!stored) continue;
    const currentKey = hashKey(group);
    const storedKey = [...stored.hashes].sort().join('|');
    if (currentKey !== storedKey) continue; // 内容变过 → 不沿用
    // 存的时候某一边可能存在,现在该边没了就不能套
    const sides = group.variants.map((v) => v.side);
    if (stored.selection === 'both') {
      if (!sides.includes('A') || !sides.includes('B')) continue;
    } else if (!sides.includes(stored.selection)) {
      continue;
    }
    group.selection = stored.selection;
    group.confirmed = true;
    group.rationale = stored.rationale;
    restored += 1;
  }
  return { restored };
}

export function saveDecision(group: CardGroup): void {
  const all = readAll();
  all[group.id] = {
    selection: group.selection,
    rationale: group.rationale,
    hashes: group.variants.map((v) => v.hash),
  };
  writeAll(all);
}

export function clearDecisions(): void {
  localStorage.removeItem(STORAGE_KEY);
}
