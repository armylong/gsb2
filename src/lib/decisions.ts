import { Hunk } from './align';
import { Token } from './tokenize';

// 审阅决定: 标为可接受 / 并为一笔遗漏。指纹用归一形, 与空格标点开关无关。
export interface Decision {
  id: string;
  kind: 'accept' | 'merge';
  fingerprint: string;
  aText: string; // 决定作出时的甲侧内容(展示用)
  bText: string;
}

export function fingerprint(aToks: Token[], bToks: Token[]): string {
  const c = (ts: Token[]) =>
    ts
      .map((t) => t.canon)
      .filter((s) => s !== '')
      .join('|');
  return c(aToks) + '⇄' + c(bToks);
}

export interface AppliedDecisions {
  hunks: Hunk[]; // 应用决定后的差异块(接受/合并已标注)
  pending: Decision[]; // 原稿改动后放不回去、等待重新确认的决定
}

export function applyDecisions(hunks: Hunk[], decisions: Decision[]): AppliedDecisions {
  const list: Hunk[] = hunks.map((h) => ({ ...h }));
  const used = new Set<string>();
  const pending: Decision[] = [];
  for (const d of decisions) {
    if (d.kind === 'accept') {
      const h = list.find(
        (x) =>
          !x.accepted &&
          x.kind !== 'merged' &&
          !used.has(x.id) &&
          fingerprint(x.aTokens, x.bTokens) === d.fingerprint,
      );
      if (h) {
        h.accepted = true;
        h.decisionId = d.id;
        used.add(h.id);
      } else {
        pending.push(d);
      }
    } else {
      let done = false;
      for (let i = 0; i + 1 < list.length; i++) {
        const h1 = list[i];
        const h2 = list[i + 1];
        if (h1.kind === 'merged' || h2.kind === 'merged') continue;
        if (used.has(h1.id) || used.has(h2.id)) continue;
        const fp = fingerprint(
          [...h1.aTokens, ...h2.aTokens],
          [...h1.bTokens, ...h2.bTokens],
        );
        if (fp === d.fingerprint) {
          list.splice(i, 1, {
            id: h1.id + '+' + h2.id,
            kind: 'merged',
            aSent: h1.aSent,
            bSent: h1.bSent,
            aPos: h1.aPos,
            bPos: h1.bPos,
            aTokens: [...h1.aTokens, ...h2.aTokens],
            bTokens: [...h1.bTokens, ...h2.bTokens],
            aRaw: [h1.aRaw, h2.aRaw].filter(Boolean).join(' … '),
            bRaw: [h1.bRaw, h2.bRaw].filter(Boolean).join(' … '),
            decisionId: d.id,
            children: [h1, h2],
          });
          used.add(h1.id);
          used.add(h2.id);
          done = true;
          break;
        }
      }
      if (!done) pending.push(d);
    }
  }
  return { hunks: list, pending };
}
