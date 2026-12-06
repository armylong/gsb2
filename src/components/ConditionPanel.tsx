import { useMemo, useState } from 'react';
import { Fraction, ZERO, fAdd, fDescribe, fDiv, fIsZero, fToString } from '../fraction';
import { COLOR_LABEL, COLORS, Color, TreeNode, outcomeKeyOfPath } from '../rule';
import { ColorChip } from './Beads';

type ConditionOutcome = Color | 'empty';

interface Props {
  tree: TreeNode[];
  stepCount: number;
}

interface LeafPath {
  path: TreeNode[];
  leaf: TreeNode;
}

function collectLeafPaths(nodes: TreeNode[], prefix: TreeNode[] = []): LeafPath[] {
  const out: LeafPath[] = [];
  for (const n of nodes) {
    const path = [...prefix, n];
    if (n.children.length === 0) out.push({ path, leaf: n });
    else out.push(...collectLeafPaths(n.children, path));
  }
  return out;
}

function outcomeLabelOf(o: ConditionOutcome): string {
  return o === 'empty' ? '空盒' : `${COLOR_LABEL[o]}色`;
}

export function ConditionPanel({ tree, stepCount }: Props) {
  const [step, setStep] = useState(1);
  const [outcome, setOutcome] = useState<ConditionOutcome>('blue');

  const leafPaths = useMemo(() => collectLeafPaths(tree), [tree]);

  const analysis = useMemo(() => {
    const idx = step - 1;
    // 这一步在所有分支里实际会出现什么（用于解释"为什么不可能"）
    const reachable = new Set<string>();
    for (const { path } of leafPaths) {
      const n = path[idx];
      if (!n) continue;
      reachable.add(n.empty ? '空盒' : `${COLOR_LABEL[n.color!]}色`);
    }

    const matches = leafPaths.filter(({ path }) => {
      const n = path[idx];
      if (!n) return false;
      return outcome === 'empty' ? n.empty : !n.empty && n.color === outcome;
    });

    const total = matches.reduce<Fraction>((acc, m) => fAdd(acc, m.leaf.cumProb), ZERO);
    const firstRed = matches
      .filter(({ path }) => path[0] && !path[0].empty && path[0].color === 'red')
      .reduce<Fraction>((acc, m) => fAdd(acc, m.leaf.cumProb), ZERO);

    return { reachable, matches, total, firstRed };
  }, [leafPaths, step, outcome]);

  const impossible = analysis.matches.length === 0;

  return (
    <section className="panel">
      <h2>3 · 设一个观察条件来核对</h2>
      <div className="condition-picker">
        我想看：第
        <select value={step} onChange={(e) => setStep(Number(e.target.value))}>
          {Array.from({ length: stepCount }, (_, i) => (
            <option key={i + 1} value={i + 1}>
              {i + 1}
            </option>
          ))}
        </select>
        步
        <select
          value={outcome}
          onChange={(e) => setOutcome(e.target.value as ConditionOutcome)}
        >
          {COLORS.map((c) => (
            <option key={c} value={c}>
              抽到{COLOR_LABEL[c]}色
            </option>
          ))}
          <option value="empty">遇到空盒</option>
        </select>
      </div>

      {impossible ? (
        <div className="impossible">
          <strong>这个条件不可能发生。</strong>
          <p>
            按现在的规则，第 {step} 步在所有分支里只会出现：
            {[...analysis.reachable].join('、') || '（没有分支能走到这一步）'}
            ；不可能出现「{outcomeLabelOf(outcome)}」。
          </p>
          {outcome !== 'empty' && (
            <p className="hint">
              提示：检查这一步会用到哪个盒子、那种颜色的珠子在那之前会不会已经被拿完。
            </p>
          )}
        </div>
      ) : (
        <div className="condition-result">
          <p>
            满足条件的路线共 {analysis.matches.length} 条，总机会 ={' '}
            <strong>{fDescribe(analysis.total)}</strong>
          </p>
          <ul>
            {analysis.matches.map(({ path, leaf }) => (
              <li key={leaf.id}>
                {path.map((n) =>
                  n.empty ? (
                    <span key={n.id} className="node-empty">
                      空盒
                    </span>
                  ) : (
                    <ColorChip key={n.id} color={n.color!} />
                  ),
                )}
                <span className="route-key">{outcomeKeyOfPath(path)}</span>
                <span className="node-cum">{fToString(leaf.cumProb)}</span>
              </li>
            ))}
          </ul>
          <p>
            在这些路线里，第一步抽到红色的比例 = {fToString(analysis.firstRed)} ÷{' '}
            {fToString(analysis.total)} ={' '}
            <strong>
              {fIsZero(analysis.firstRed)
                ? '0（这些路线第一步都不是红色）'
                : fDescribe(fDiv(analysis.firstRed, analysis.total))}
            </strong>
          </p>
        </div>
      )}
    </section>
  );
}
