import { useMemo, useState } from 'react';
import { Fraction, fAdd, fDescribe, fToNumber, fToString } from '../fraction';
import {
  Rule,
  TreeNode,
  boxTotal,
  collectLeaves,
  buildTree,
  outcomeKeyOfPath,
  pathTo,
  ruleSummary,
} from '../rule';
import {
  StepOutcome,
  Trial,
  boxForStep,
  replayStates,
  simulateTrial,
  trialKey,
} from '../simulate';
import { Beads, ColorChip } from './Beads';

interface Session {
  id: number;
  version: number;
  label: string;
  snapshot: Rule;
  trials: Trial[];
}

interface Props {
  rule: Rule;
  ruleVersion: number;
}

let sessionSeq = 1;

export function ExperimentPanel({ rule, ruleVersion }: Props) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [manual, setManual] = useState<StepOutcome[]>([]);
  const [batchSize, setBatchSize] = useState(50);

  const active = sessions.find((s) => s.id === activeId) ?? null;

  /** 当前规则对应的批次；规则换过就新开一个批次，旧批次原样保留 */
  const ensureSession = (): Session => {
    if (active && active.version === ruleVersion) return active;
    const s: Session = {
      id: sessionSeq++,
      version: ruleVersion,
      label: ruleSummary(rule),
      snapshot: JSON.parse(JSON.stringify(rule)) as Rule,
      trials: [],
    };
    setSessions((prev) => [...prev, s]);
    setActiveId(s.id);
    return s;
  };

  const appendTrials = (trials: Trial[]) => {
    const s = ensureSession();
    setSessions((prev) =>
      prev.map((it) => (it.id === s.id ? { ...it, trials: [...it.trials, ...trials] } : it)),
    );
  };

  // ---------- 手动逐次抽取 ----------
  const manualDone =
    manual.length >= rule.steps.length || manual.includes('empty');
  const manualStates = replayStates(rule, manual);
  const nextBox = manualDone ? null : boxForStep(rule, manual.length, manual);

  const drawOnce = () => {
    if (manualDone || nextBox === null) return;
    const before = manualStates[nextBox];
    const total = boxTotal(before);
    let next: StepOutcome[];
    if (total === 0) {
      next = [...manual, 'empty'];
    } else {
      let r = Math.random() * total;
      let drawn: StepOutcome = 'red';
      for (const c of ['red', 'blue', 'green'] as const) {
        if (before[c] > 0) {
          if (r < before[c]) {
            drawn = c;
            break;
          }
          r -= before[c];
        }
      }
      next = [...manual, drawn];
    }
    setManual(next);
    const done = next.length >= rule.steps.length || next.includes('empty');
    if (done) {
      appendTrials([
        { outcomes: next, endedEmpty: next.includes('empty') },
      ]);
    }
  };

  const runBatch = () => {
    const trials: Trial[] = [];
    for (let i = 0; i < batchSize; i++) trials.push(simulateTrial(rule));
    appendTrials(trials);
  };

  return (
    <section className="panel">
      <h2>4 · 动手抽一抽、做批小实验</h2>

      <div className="manual-area">
        <h3>逐次抽取（按当前规则）</h3>
        <div className="manual-status">
          {manual.map((o, i) => (
            <span key={i} className="manual-step">
              第{i + 1}步
              {o === 'empty' ? (
                <span className="node-empty">空盒</span>
              ) : (
                <ColorChip color={o} />
              )}
            </span>
          ))}
          {!manualDone && nextBox && (
            <span className="manual-step pending">
              第{manual.length + 1}步：从盒{nextBox}抽，盒里还有{' '}
              {boxTotal(manualStates[nextBox])} 颗
              <Beads box={manualStates[nextBox]} />
            </span>
          )}
          {manualDone && manual.includes('empty') && (
            <span className="node-empty">盒子空了，提前结束</span>
          )}
        </div>
        <div className="manual-buttons">
          {!manualDone ? (
            <button onClick={drawOnce}>抽第 {manual.length + 1} 步</button>
          ) : (
            <button onClick={() => setManual([])}>再抽一轮</button>
          )}
          {manual.length > 0 && !manualDone && (
            <button onClick={() => setManual([])}>放弃这轮</button>
          )}
        </div>
      </div>

      <div className="batch-area">
        <h3>小批量实验</h3>
        <label>
          一次跑
          <select value={batchSize} onChange={(e) => setBatchSize(Number(e.target.value))}>
            <option value={10}>10</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
          </select>
          遍
        </label>
        <button onClick={runBatch}>开始实验</button>
        <span className="hint">理论分数和实际抽到的次数分开列在下面的表里</span>
      </div>

      {sessions.length === 0 && <p className="hint">还没有实验记录，先抽一次或跑一批。</p>}
      {sessions.map((s) => (
        <SessionView
          key={s.id}
          session={s}
          isActive={s.id === activeId}
          onFocus={() => setActiveId(s.id)}
        />
      ))}
    </section>
  );
}

function SessionView({
  session,
  isActive,
  onFocus,
}: {
  session: Session;
  isActive: boolean;
  onFocus: () => void;
}) {
  const theory = useMemo(() => {
    const tree = buildTree(session.snapshot);
    const map = new Map<string, Fraction>();
    for (const leaf of collectLeaves(tree)) {
      const path = pathTo(tree, leaf.id) as TreeNode[];
      map.set(outcomeKeyOfPath(path), leaf.cumProb);
    }
    return map;
  }, [session.snapshot]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of session.trials) {
      const k = trialKey(t);
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return map;
  }, [session.trials]);

  const keys = useMemo(() => {
    const all = new Set<string>([...theory.keys(), ...counts.keys()]);
    return [...all].sort(
      (a, b) => fToNumber(theory.get(b) ?? { n: 0, d: 1 }) - fToNumber(theory.get(a) ?? { n: 0, d: 1 }),
    );
  }, [theory, counts]);

  const total = session.trials.length;

  return (
    <div className={isActive ? 'session active' : 'session'} onClick={onFocus}>
      <h3>
        实验批次 #{session.id}
        {isActive ? '（当前规则）' : '（旧规则，原样保留）'}
      </h3>
      <p className="session-label">{session.label}</p>
      {total === 0 ? (
        <p className="hint">这个批次还没有数据。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>结局</th>
              <th>理论分数</th>
              <th>抽到次数</th>
              <th>实际频率</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => {
              const t = theory.get(k);
              const c = counts.get(k) ?? 0;
              return (
                <tr key={k} className={k.includes('空盒') ? 'row-empty' : ''}>
                  <td>{k}</td>
                  <td>{t ? fDescribe(t) : '—'}</td>
                  <td>{c}</td>
                  <td>{(c / total).toFixed(3)}</td>
                </tr>
              );
            })}
            <tr className="row-total">
              <td>合计</td>
              <td>
                {fToString(
                  [...theory.values()].reduce<Fraction>(fAdd, { n: 0, d: 1 }),
                )}
              </td>
              <td>{total}</td>
              <td>1.000</td>
            </tr>
          </tbody>
        </table>
      )}
    </div>
  );
}
