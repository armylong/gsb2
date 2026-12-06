import { useState, type CSSProperties, type ReactNode } from 'react';
import {
  EXERCISES,
  SMALL_N,
  MAX_GROUPS,
  METHODS,
  cellTrace,
  deltaTrace,
  evalCell,
  cellBlocking,
  fmtPct,
  fmtPp,
  fmtInt,
  labTrace,
  totalTrace,
  type Analysis,
  type Scene,
  type GroupState,
  type MethodId,
} from './core';
import { TraceView, useLesson, useGroupColor } from './ui';
import { GroupRateChart, WeightMixChart, ContributionChart, DeltaChart, DecompChart, RatePairChart } from './charts';

/* ---------------- 区块标题 ---------------- */

export function SectionHead({ num, title, sub, id }: { num: string; title: string; sub?: ReactNode; id?: string }) {
  return (
    <div className="section-head" id={id}>
      <span className="section-num">{num}</span>
      <h2>{title}</h2>
      {sub ? <div className="section-sub" style={{ flexBasis: '100%', marginBottom: 0 }}>{sub}</div> : null}
    </div>
  );
}

/* ---------------- App 传给各区块的动作 ---------------- */

export interface SceneActions {
  setCell: (gid: string, m: MethodId, field: 'n' | 'p', value: string) => void;
  setGroupName: (gid: string, name: string) => void;
  toggleInclude: (gid: string) => void;
  addGroup: () => void;
  removeGroup: (id: string) => void;
  setWeightPct: (index: number, pct: number) => void;
  toggleLock: (index: number) => void;
  setCohort: (value: string) => void;
  applyScheme: (kind: 'uniform' | 'actualA' | 'actualB' | 'average' | 'unlockAll') => void;
  loadPreset: (id: string) => void;
  importFile: (file: File) => Promise<{ ok: boolean; message: string }>;
  exportScene: () => void;
  copyJson: () => void;
  copyLink: () => void;
}

/* ============================================================
 * 区块一：数据录入与校验
 * ============================================================ */

function RateChip({ group, method }: { group: GroupState; method: MethodId }) {
  const { openTrace } = useLesson();
  const cell = evalCell(group[method]);
  const usable = cell.rate !== null;
  const stateClass =
    cell.status === 'zero' ? 'state-zero'
    : cell.status === 'oor' || cell.status === 'invalid' ? 'state-error'
    : cell.status === 'small' ? 'state-small'
    : '';
  const label = usable
    ? fmtPct(cell.rate, 2)
    : cell.status === 'zero' ? '分母为 0 · —'
    : cell.status === 'small' ? fmtPct(cell.rate, 2)
    : cell.status === 'oor' ? '越界 · 不可算'
    : cell.status === 'invalid' ? '无效 · 不可算'
    : '未填写 · 待计算';
  return (
    <button
      type="button"
      className={`rate-chip ${stateClass}`}
      onClick={() => openTrace(cellTrace(group, method, cell))}
      aria-label={`查看${METHODS.find((m) => m.id === method)!.name}在${group.name}的比例计算：${label}`}
      title="点击查看这个比例由哪些数算出来"
    >
      <span>{label}</span>
      <span className="info-glyph" aria-hidden>ⓘ</span>
    </button>
  );
}

function CellEditor({ group, method, actions }: { group: GroupState; method: MethodId; actions: SceneActions }) {
  const cell = evalCell(group[method]);
  const errors = cell.messages.filter((m) => m.kind === 'error');
  const notes = cell.messages.filter((m) => m.kind === 'note');
  const nErr = cell.n === null && group[method].n.trim() !== '';
  const pErr = cell.p === null && group[method].p.trim() !== '';
  const over = cell.status === 'oor';
  return (
    <div className="cell-block">
      <div className="cell-inputs">
        <div className={`count-field ${nErr || over ? 'has-error' : ''}`}>
          <label htmlFor={`n-${group.id}-${method}`}>尝试数</label>
          <input
            id={`n-${group.id}-${method}`}
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={group[method].n}
            placeholder="0"
            aria-invalid={nErr || over}
            onChange={(e) => actions.setCell(group.id, method, 'n', e.target.value)}
          />
        </div>
        <div className={`count-field ${pErr || over ? 'has-error' : cell.status === 'small' ? 'has-warn' : ''}`}>
          <label htmlFor={`p-${group.id}-${method}`}>过关数</label>
          <input
            id={`p-${group.id}-${method}`}
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={group[method].p}
            placeholder="0"
            aria-invalid={pErr || over}
            onChange={(e) => actions.setCell(group.id, method, 'p', e.target.value)}
          />
        </div>
      </div>
      <RateChip group={group} method={method} />
      {errors.slice(0, 2).map((m, i) => (
        <div className="cell-msg" key={`e${i}`}><span className="msg-icon" aria-hidden>⚠</span><span>{m.text}</span></div>
      ))}
      {errors.length === 0 && notes.slice(0, 1).map((m, i) => (
        <div className="cell-msg note" key={`n${i}`}><span className="msg-icon" aria-hidden>●</span><span>{m.text}</span></div>
      ))}
    </div>
  );
}

export function DataTableSection({ scene, analysis, actions }: { scene: Scene; analysis: Analysis; actions: SceneActions }) {
  const { focusId, clearFocus, openTrace } = useLesson();
  const colorOf = useGroupColor();
  const focusedGroup = scene.groups.find((g) => g.id === focusId) ?? null;

  return (
    <section className="lesson-section" id="data">
      <SectionHead num="01" title="填入两种做法在各起点组的尝试数与过关数"
        sub="数据全部是虚构测验的人数，不涉及任何学生个人资料。每个比例都能点开看它由哪两个数算出；小样本、零分母、过关数越界会分别提示。" />
      <div className="card data-card">
        <div className="data-toolbar">
          <div className="card-title">
            计数录入表
            <span className="badge badge-muted">{scene.groups.length} / {MAX_GROUPS} 个起点组</span>
          </div>
          <button className="btn btn-primary btn-sm" onClick={actions.addGroup} disabled={scene.groups.length >= MAX_GROUPS}>
            ＋ 添加起点组
          </button>
        </div>

        {focusedGroup ? (
          <div className="focus-banner" role="status">
            <span className="fb-dot" style={{ background: colorOf(focusedGroup.colorSlot) }} aria-hidden />
            <span>
              已定位到来源起点组 <strong>「{focusedGroup.name}」</strong>
              {focusId ? '——上方整体构成图中你选中的那块，就取自这一行的计数。' : ''}
            </span>
            <button className="btn btn-sm btn-ghost" onClick={clearFocus}>清除定位 ✕</button>
          </div>
        ) : null}

        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th className="group-col">起点组（按摸底水平划分）</th>
                <th className="method-head"><span className="method-dot" style={{ background: 'var(--c-a)' }} />做法甲 · 计数与过关率</th>
                <th className="method-head"><span className="method-dot" style={{ background: 'var(--c-b)' }} />做法乙 · 计数与过关率</th>
                <th>组内差<br />乙 − 甲</th>
              </tr>
            </thead>
            <tbody>
              {scene.groups.map((g) => {
                const ga = analysis.groups.find((x) => x.group.id === g.id)!;
                return (
                  <tr
                    key={g.id}
                    id={`group-row-${g.id}`}
                    className={`group-row ${g.included ? '' : 'excluded'}`}
                    data-focus={focusId === g.id}
                  >
                    <td>
                      <div className="group-cell">
                        <div className="group-name-row">
                          <span className="group-color-dot" style={{ background: colorOf(g.colorSlot) }} aria-hidden />
                          <input
                            className="group-name-input"
                            value={g.name}
                            aria-label={`起点组名称`}
                            onChange={(e) => actions.setGroupName(g.id, e.target.value)}
                          />
                          <button className="icon-btn" aria-label={`删除起点组 ${g.name}`} title="删除该组" onClick={() => actions.removeGroup(g.id)}>🗑</button>
                        </div>
                        <label className="include-row">
                          <span className="switch">
                            <input type="checkbox" checked={g.included} onChange={() => actions.toggleInclude(g.id)} aria-label={`${g.name}是否纳入整体比较`} />
                            <span className="track" /><span className="thumb" />
                          </span>
                          {g.included ? '纳入整体分母' : '已排除出整体'}
                        </label>
                      </div>
                    </td>
                    <td><CellEditor group={g} method="A" actions={actions} /></td>
                    <td><CellEditor group={g} method="B" actions={actions} /></td>
                    <td>
                      <div className="delta-cell">
                        {ga.deltaPp !== null ? (
                          <button
                            className={`delta-chip ${ga.deltaSign === 0 ? 'zero' : ga.deltaSign! > 0 ? 'pos' : 'neg'}`}
                            onClick={() => openTrace(deltaTrace(analysis))}
                            title="点击查看差值的精确计算"
                          >
                            {fmtPp(ga.deltaPp, 2)}
                          </button>
                        ) : (
                          <span className="delta-chip na">— 不可算</span>
                        )}
                        <div style={{ marginTop: 6 }}>
                          <button className="btn btn-sm btn-ghost" style={{ padding: '3px 9px', fontSize: 11.5 }}
                            onClick={() => openTrace(deltaTrace(analysis))}>
                            差值明细
                          </button>
                        </div>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="table-foot">
          <div className="state-legend">
            <span><span className="badge badge-warn">●</span> 总数很小：尝试数 &lt; {SMALL_N}</span>
            <span><span className="badge badge-muted">∅</span> 分母为零：尝试数 = 0</span>
            <span><span className="badge badge-err">⚠</span> 过关数越界：p &gt; n 或输入非法</span>
            <span><span className="badge badge-info">ⓘ</span> 点任意比例看计算过程</span>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ============================================================
 * 区块二：图表组
 * ============================================================ */

export function ChartsSection({ analysis }: { analysis: Analysis }) {
  return (
    <section className="lesson-section" id="charts">
      <SectionHead num="02" title="先看各组，再看整体：权重和比例是两种东西"
        sub="图①④用做法配色讲过关比例与方向；图②③用起点组配色讲人数权重与整体构成。两套颜色各有图例，不要把它们当成同一套编码。" />
      <div className="grid-charts">
        <GroupRateChart analysis={analysis} />
        <WeightMixChart analysis={analysis} />
        <div style={{ gridColumn: '1 / -1' }}>
          <ContributionChart analysis={analysis} />
        </div>
        <DeltaChart analysis={analysis} />
        <DecompChart analysis={analysis} />
      </div>
    </section>
  );
}

/* ============================================================
 * 区块三：方向判定 + 跨零提示 + 分母交代
 * ============================================================ */

export interface CrossEvent {
  id: number;
  fromPp: number | null;
  toPp: number | null;
}

function storyCopy(a: Analysis): { tone: string; icon: string; title: string; body: ReactNode; items: ReactNode[] } {
  if (a.story === 'data-error') {
    const blocked = [...a.totals.A.blockers, ...a.totals.B.blockers].filter((v, i, arr) => arr.indexOf(v) === i);
    return {
      tone: 'state-error', icon: '⚠', title: '有计数尚未通过校验，整体方向暂不能判定',
      body: '整体率要求纳入组的分子、分母都有效。请回到 01 表修正红色标记的单元格。',
      items: [<>阻断整体计算的起点组：<strong>{blocked.join('、') || '（见各单元格提示）'}</strong></>, <>小样本与零分母不会阻断求和；只有未填、非法或过关数越界会。</>],
    };
  }
  if (a.story === 'no-overall') {
    return {
      tone: 'state-muted', icon: '∅', title: '纳入整体的尝试总数为 0',
      body: '两种做法在当前纳入的起点组里都没有尝试人数，整体过关率无定义。勾选至少一个有尝试数的组即可恢复。',
      items: [<>在 01 表用「纳入整体分母」开关改变统计范围。</>],
    };
  }
  if (a.story === 'equal') {
    const A = a.totals.A;
    const B = a.totals.B;
    return {
      tone: 'state-equal', icon: '＝', title: '两种做法的整体差异精确等于 0',
      body: '这是一个独立状态：不是「看起来差不多」，而是两个分数严格相等（交叉相乘相等）。',
      items: [
        <>甲整体率 = {A.P}/{A.N} = <strong>{fmtPct(A.rate, 2)}</strong>；乙整体率 = {B.P}/{B.N} = <strong>{fmtPct(B.rate, 2)}</strong></>,
        <>精确校验：{B.P} × {A.N} = <strong>{B.P * A.N}</strong>，{A.P} × {B.N} = {A.P * B.N}，两个乘积相等，所以两个分数严格相同。</>,
        <>注意与「四舍五入后相同」区分：那个场景的精确差值并不为 0（见练习三）。</>,
      ],
    };
  }
  if (a.story === 'reversal' && a.decomp) {
    const terms = a.decomp.terms;
    const bHeavy = [...terms].sort((p, q) => (q.wB - q.wA) - (p.wB - p.wA))[0];
    const aHeavy = [...terms].sort((p, q) => (p.wB - p.wA) - (q.wB - q.wA))[0];
    const avgRate = (t: (typeof terms)[number]) => fmtPct((t.rA + t.rB) / 2, 1);
    return {
      tone: 'state-reversal', icon: '⇄', title: '聚合方向反过来了：这就是辛普森悖论',
      body: '每个起点组内都是做法乙更高（或至少组内效应为正），但把人合起来后，乙的整体率反而更低。原因不在任何一组的过关率，而在两组面对的人数配比不同。',
      items: [
        <>整体差值 <strong>{fmtPp(a.deltaPp, 2)}</strong> ＝ 组内效应 <strong>{fmtPp(a.decomp.withinPp, 2)}</strong> ＋ 权重结构效应 <strong>{fmtPp(a.decomp.mixPp, 2)}</strong>（见图⑤）。</>,
        bHeavy && aHeavy ? <>配比差异是反转的根源：「<strong>{bHeavy.name}</strong>」在做法乙的尝试中占 {(bHeavy.wB * 100).toFixed(1)}%，在做法甲中只占 {(bHeavy.wA * 100).toFixed(1)}%（该组平均过关率约 {avgRate(bHeavy)}，是低起点组）；「<strong>{aHeavy.name}</strong>」正好相反——甲占 {(aHeavy.wA * 100).toFixed(1)}%、乙占 {(aHeavy.wB * 100).toFixed(1)}%（平均率约 {avgRate(aHeavy)}，是高起点组）。乙的人群更集中在低率组，结构效应因此为大负数。</> : null,
        <>整体率是 Σ 权重 × 组率 的加权平均：<strong>分组比较</strong>回答「在同样起点的人里谁更好」，<strong>聚合比较</strong>回答「在各自实际招来的人群里谁的总过关更多」——问题不同，答案可以相反。</>,
        <>动手验证：到 04 权重实验室点「统一等权」，给两种做法同一套假权重，反转会立刻改变。</>,
      ].filter(Boolean) as ReactNode[],
    };
  }
  const sign = a.deltaSign ?? 0;
  const groupDirs = a.groups.filter((g) => g.group.included && g.deltaSign !== null).map((g) => `${g.group.name} ${fmtPp(g.deltaPp, 1)}`);
  return {
    tone: 'state-same', icon: sign < 0 ? '↓' : '↑',
    title: sign < 0 ? '方向一致：各组与整体都是做法甲更高' : '方向一致：各组与整体都是做法乙更高',
    body: '当前数据里，组内比较与聚合比较没有发生方向冲突，权重差异不足以把整体差值掀过零轴。这是最常见、也最容易建立直觉的情形。',
    items: [
      <>各组组内差值：{groupDirs.join('；') || '（无可算组）'}。</>,
      <>整体差值为 <strong>{fmtPp(a.deltaPp, 2)}</strong>，与组内效应方向相同；权重结构效应没有压倒组内效应。</>,
      <>可以载入「练习二 · 聚合相反」对比同一套组率如何因配比不同而反转。</>,
    ],
  };
}

function MetricTiles({ analysis }: { analysis: Analysis }) {
  const A = analysis.totals.A;
  const B = analysis.totals.B;
  const signClass = analysis.deltaSign === null ? '' : analysis.deltaSign > 0 ? 'pos' : analysis.deltaSign < 0 ? 'neg' : 'zero';
  return (
    <div className="metric-row">
      <div className="metric-tile">
        <div className="m-label"><span className="swatch" style={{ background: 'var(--c-a)' }} />做法甲整体率</div>
        <div className="m-value">{fmtPct(A.rate, analysis.rounding.precision)}</div>
        <div className="m-sub">{A.status === 'ok' ? `${fmtInt(A.P)} / ${fmtInt(A.N)} 人` : A.status === 'blocked' ? '数据被阻断' : '分母为 0'}</div>
      </div>
      <div className="metric-tile">
        <div className="m-label"><span className="swatch" style={{ background: 'var(--c-b)' }} />做法乙整体率</div>
        <div className="m-value">{fmtPct(B.rate, analysis.rounding.precision)}</div>
        <div className="m-sub">{B.status === 'ok' ? `${fmtInt(B.P)} / ${fmtInt(B.N)} 人` : B.status === 'blocked' ? '数据被阻断' : '分母为 0'}</div>
      </div>
      <div className="metric-tile">
        <div className="m-label">整体差异（乙−甲）</div>
        <div className={`m-value ${signClass}`} style={{ fontSize: 'clamp(20px, 2.6vw, 28px)' }}>{fmtPp(analysis.deltaPp, 2)}</div>
        <div className="m-sub">
          {analysis.rounding.exactEqual ? '精确相等（独立状态）'
            : analysis.rounding.hiddenGap ? `当前${analysis.rounding.precision === 0 ? '整数' : `${analysis.rounding.precision}位`}显示把差距盖住`
            : analysis.deltaSign === null ? '暂不可算'
            : analysis.deltaSign > 0 ? '乙整体更高' : '甲整体更高'}
        </div>
      </div>
    </div>
  );
}

function DenominatorPanel({ scene, analysis, actions }: { scene: Scene; analysis: Analysis; actions: SceneActions }) {
  const excluded = scene.groups.filter((g) => !g.included);
  const allSum = (m: MethodId) => {
    let N = 0;
    let P = 0;
    let blocked = false;
    scene.groups.forEach((g) => {
      const c = evalCell(g[m]);
      if (cellBlocking(c)) blocked = true;
      N += c.n ?? 0;
      P += c.p ?? 0;
    });
    return { N, P, blocked };
  };

  return (
    <div className="card">
      <div className="card-title">整体分母怎么变：排除起点组的账本</div>
      <p className="card-sub">整体率的分母是「纳入组的尝试人数之和」。取消某组的纳入开关，该组的尝试数与过关数会同时从分子、分母中扣除。</p>

      <div className="denom-list">
        {(['A', 'B'] as MethodId[]).map((m) => {
          const t = analysis.totals[m];
          return (
            <div className="denom-row" key={m}>
              <div className="dr-head">
                <span className="denom-method">
                  <span className="dm-name"><span className="swatch" style={{ background: `var(--c-${m.toLowerCase()})` }} />{METHODS.find((x) => x.id === m)!.name}当前分母</span>
                </span>
                <span className="badge badge-muted num">N = {t.sumNExpr} = {fmtInt(t.N)}</span>
              </div>
              <div className="denom-arrow">
                分子 P = {t.sumPExpr} = <strong>{fmtInt(t.P)}</strong>；
                整体率 = {t.status === 'ok' ? `${fmtInt(t.P)}/${fmtInt(t.N)} = ${fmtPct(t.rate, 2)}` : t.status === 'blocked' ? '有越界/未填数据，暂不算' : '分母为 0'}
              </div>
            </div>
          );
        })}
      </div>

      {excluded.length === 0 ? (
        <div className="denom-empty" style={{ marginTop: 12 }}>
          当前所有起点组都纳入整体。想观察「排除几个人的起点组后分母怎么变」？
          <div style={{ marginTop: 10 }}>
            <button className="btn btn-sm" onClick={() => scene.groups[0] && actions.toggleInclude(scene.groups[0].id)}>
              试把「{scene.groups[0]?.name ?? '第一个组'}」移出整体
            </button>
          </div>
        </div>
      ) : (
        <div className="denom-list">
          {excluded.map((g) => {
            const aA = allSum('A');
            const aB = allSum('B');
            const inA = analysis.totals.A;
            const inB = analysis.totals.B;
            const cA = evalCell(g.A);
            const cB = evalCell(g.B);
            return (
              <div className="denom-row" key={g.id}>
                <div className="dr-head">
                  <span className="group-color-dot" style={{ background: `var(--g${g.colorSlot})` }} />
                  已排除「{g.name}」
                  <button className="btn btn-sm btn-ghost" style={{ marginLeft: 'auto' }} onClick={() => actions.toggleInclude(g.id)}>恢复纳入</button>
                </div>
                <div className="dr-grid">
                  <div className="denom-method">
                    <span className="dm-name" style={{ color: 'var(--c-a)' }}>做法甲</span>
                    <div className="denom-arrow">
                      分母 <span className="from num">{fmtInt(aA.N)}</span> → <span className="to num">{fmtInt(inA.N)}</span>
                      <span className="delta-tag" style={{ color: 'var(--err-text)' }}>−{fmtInt(cA.n ?? 0)} 尝试</span>
                    </div>
                    <div className="denom-arrow">
                      分子 <span className="from num">{fmtInt(aA.P)}</span> → <span className="to num">{fmtInt(inA.P)}</span>
                      <span className="delta-tag" style={{ color: 'var(--warn-text)' }}>−{fmtInt(cA.p ?? 0)} 过关</span>
                    </div>
                  </div>
                  <div className="denom-method">
                    <span className="dm-name" style={{ color: 'var(--c-b)' }}>做法乙</span>
                    <div className="denom-arrow">
                      分母 <span className="from num">{fmtInt(aB.N)}</span> → <span className="to num">{fmtInt(inB.N)}</span>
                      <span className="delta-tag" style={{ color: 'var(--err-text)' }}>−{fmtInt(cB.n ?? 0)} 尝试</span>
                    </div>
                    <div className="denom-arrow">
                      分子 <span className="from num">{fmtInt(aB.P)}</span> → <span className="to num">{fmtInt(inB.P)}</span>
                      <span className="delta-tag" style={{ color: 'var(--warn-text)' }}>−{fmtInt(cB.p ?? 0)} 过关</span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          <p className="card-sub" style={{ marginTop: 10 }}>
            被排除的组仍出现在图①④中（淡化并标注「已排除」），方便你对照；但图③整体块、方向判定与上方指标只统计纳入组。
          </p>
        </div>
      )}
    </div>
  );
}

export function StorySection({ scene, analysis, actions, crossEvent, onDismissCross }: {
  scene: Scene;
  analysis: Analysis;
  actions: SceneActions;
  crossEvent: CrossEvent | null;
  onDismissCross: () => void;
}) {
  const copy = storyCopy(analysis);
  return (
    <section className="lesson-section" id="story">
      <SectionHead num="03" title="跨过零的时候，页面会告诉你发生了什么"
        sub="方向状态由同一套精确计数实时判定：正、负、精确相等、被舍入掩盖各有独立卡片；修改数据或纳入范围导致符号翻转时，会出现跨零提示。" />

      {crossEvent ? (
        <div className="cross-event" role="alert">
          <div className="ce-icon" aria-hidden>{'⇄'}</div>
          <div>
            <h3>整体差异跨过了零：{fmtPp(crossEvent.fromPp, 2)} → {fmtPp(crossEvent.toPp, 2)}</h3>
            <p>
              两种做法的整体优劣方向在刚才的操作后翻转了。注意：各组内的过关率并没有被自动改写——
              这次翻转来自你修改的计数，或排除/纳入了某些起点组；在 04 权重实验室里替换权重造成的跨零，会在那里单独提示。
            </p>
          </div>
          <button className="icon-btn ce-close" aria-label="关闭跨零提示" onClick={onDismissCross}>✕</button>
        </div>
      ) : null}

      <div className="story-grid">
        <div className="card story-card">
          <MetricTiles analysis={analysis} />
          <div className={`state-hero ${copy.tone}`}>
            <div className="state-icon" aria-hidden>{copy.icon}</div>
            <div>
              <h3>{copy.title}</h3>
              <p>{copy.body}</p>
            </div>
          </div>
          {analysis.rounding.hiddenGap ? (
            <div className="state-hero state-rounded" style={{ padding: 14 }}>
              <div className="state-icon" aria-hidden>≈</div>
              <div>
                <h3 style={{ fontSize: 16 }}>差距被{analysis.rounding.precision === 0 ? '整数' : `${analysis.rounding.precision} 位小数`}四舍五入盖掉了</h3>
                <p>
                  当前显示甲 {analysis.rounding.aText}、乙 {analysis.rounding.bText}（看起来相同），
                  但精确差值是 <strong>{fmtPp(analysis.deltaPp, 2)}</strong>，两者并不严格相等。
                  用页面顶部的精度切换到 1 位或 2 位即可让差距现身；这与「精确相等」是两种不同状态。
                </p>
              </div>
            </div>
          ) : null}
          <div className="explain-list">
            {copy.items.map((it, i) => (
              <div className="explain-item" key={i}>
                <span className="ei-num">{i + 1}</span>
                <div>{it}</div>
              </div>
            ))}
          </div>
        </div>
        <DenominatorPanel scene={scene} analysis={analysis} actions={actions} />
      </div>
    </section>
  );
}

/* ============================================================
 * 区块四：权重实验室
 * ============================================================ */

function ComparePanel({
  title, variant, rateA, rateB, deltaPp, precision, children,
}: {
  title: string;
  variant: 'orig' | 'new';
  rateA: number | null;
  rateB: number | null;
  deltaPp: number | null;
  precision: number;
  children?: ReactNode;
}) {
  const sign = deltaPp === null ? null : Math.abs(deltaPp) < 1e-9 ? 0 : deltaPp > 0 ? 1 : -1;
  return (
    <div className={`compare-panel ${variant === 'new' ? 'reweighted' : ''}`}>
      <h4>
        <span className="swatch" style={{ background: variant === 'orig' ? 'var(--c-b)' : 'var(--c-a)' }} />
        {title}
      </h4>
      <RatePairChart a={rateA} b={rateB} precision={precision} label={title} />
      <div className="cp-rows">
        <div className="cp-row"><span className="k">做法甲整体率</span><span className="v">{fmtPct(rateA, 2)}</span></div>
        <div className="cp-row"><span className="k">做法乙整体率</span><span className="v">{fmtPct(rateB, 2)}</span></div>
      </div>
      <div className={`cp-delta ${sign === null ? 'na' : sign === 0 ? 'zero' : sign > 0 ? 'pos' : 'neg'}`}>
        <span>差值 乙 − 甲</span>
        <span>{fmtPp(deltaPp, 2)}</span>
      </div>
      {children}
    </div>
  );
}

export function WeightLabSection({ scene, analysis, actions }: { scene: Scene; analysis: Analysis; actions: SceneActions }) {
  const { openTrace, toast } = useLesson();
  const colorOf = useGroupColor();
  const lab = analysis.lab;
  const [dragHint, setDragHint] = useState(false);

  return (
    <section className="lesson-section" id="lab">
      <SectionHead num="04" title="权重实验室：锁住一部分人数，挪动剩余配比"
        sub="组内过关率保持原计数不变，只改每个起点组在整体里占多少权重。可以锁定若干行、拖动其余份额，也可以一键换成每组相同的「假权重」。原始计数结果与替换权重结果始终并排。" />
      <div className="card">
        <div className="lab-layout">
          <div className="lab-controls">
            <div className="cohort-row">
              <label htmlFor="cohort-n">虚构标准队列总人数</label>
              <input id="cohort-n" type="number" min={1} step={10} value={scene.lab.cohortN}
                onChange={(e) => actions.setCohort(e.target.value)} />
              <span className="card-sub" style={{ margin: 0 }}>仅用于把权重翻译成「约多少人」，不参与率的计算</span>
            </div>

            <div className="weight-rows">
              {scene.groups.map((g, i) => {
                const pct = lab.weightPct[i] ?? 0;
                const locked = scene.lab.locked[i];
                const hex = colorOf(g.colorSlot);
                return (
                  <div className={`weight-row ${locked ? 'is-locked' : ''} ${g.included ? '' : 'is-excluded'}`} key={g.id}>
                    <div className="wr-top">
                      <span className="wr-name">
                        <span className="group-color-dot" style={{ background: hex }} />
                        <span className="wr-label">{g.name}</span>
                        {!g.included ? <span className="badge badge-muted">原始整体已排除</span> : null}
                      </span>
                      <span className="wr-values">
                        <strong className="num">{pct.toFixed(1)}%</strong>
                        {lab.cohortN !== null ? <span className="num">≈ {fmtInt(lab.implied[i])} 人</span> : null}
                      </span>
                      <button
                        type="button"
                        className="lock-btn"
                        aria-pressed={!!locked}
                        aria-label={`${locked ? '解锁' : '锁定'}${g.name}的权重`}
                        title={locked ? '已锁定：拖动其他行不会改变它' : '锁定这一行的权重'}
                        onClick={() => actions.toggleLock(i)}
                      >{locked ? '🔒' : '🔓'}</button>
                    </div>
                    <input
                      className="weight-slider"
                      type="range"
                      min={0}
                      max={100}
                      step={0.5}
                      value={Number(pct.toFixed(2))}
                      disabled={!!locked}
                      aria-label={`${g.name}的权重百分比`}
                      style={{ '--wc': hex, '--fill': `${pct}%` } as CSSProperties}
                      onMouseDown={() => setDragHint(true)}
                      onChange={(e) => actions.setWeightPct(i, Number(e.target.value))}
                    />
                  </div>
                );
              })}
            </div>

            <div className="lab-actions">
              <button className="btn btn-a btn-sm" onClick={() => { actions.applyScheme('uniform'); toast('已换成统一假权重：每个起点组 1/G'); }}>
                统一等权（假权重）
              </button>
              <button className="btn btn-sm" onClick={() => actions.applyScheme('actualA')}>按甲真实配比</button>
              <button className="btn btn-sm" onClick={() => actions.applyScheme('actualB')}>按乙真实配比</button>
              <button className="btn btn-sm" onClick={() => actions.applyScheme('average')}>平均配比</button>
              <button className="btn btn-sm btn-ghost" onClick={() => actions.applyScheme('unlockAll')}>全部解锁</button>
            </div>
            <p className="chart-note" style={{ margin: 0 }}>
              锁定行的百分比保持不动；拖动任一未锁定行时，其余未锁定行按当前比例瓜分剩余份额，总和始终为 100%。
              {dragHint ? '' : '提示：先锁死「基础起点组」，再拖动其他组，最能体会配比如何左右整体率。'}
            </p>
          </div>

          <div>
            {lab.ok ? (
              lab.flip ? (
                <div className="flip-note" role="status">
                  <span aria-hidden style={{ fontSize: 18 }}>⇄</span>
                  <div>
                    <strong>换权重后，差值跨过了零：</strong>
                    原始计数差值 {fmtPp(analysis.deltaPp, 2)} → 替换权重后 {fmtPp(lab.deltaPp, 2)}。
                    两组现在用同一套权重，结构效应被拿掉，剩下的就是各组内提升的加权平均。
                  </div>
                </div>
              ) : analysis.deltaSign === 0 ? (
                <div className="flip-note ok-flip" role="status">
                  <span aria-hidden style={{ fontSize: 18 }}>＝</span>
                  <div>原始计数下两种做法精确相等；当前自定义权重下差值为 <strong>{fmtPp(lab.deltaPp, 2)}</strong>。</div>
                </div>
              ) : (
                <div className="flip-note ok-flip" role="status">
                  <span aria-hidden style={{ fontSize: 18 }}>✓</span>
                  <div>当前权重下差值 {fmtPp(lab.deltaPp, 2)}，与原始方向 {analysis.deltaSign! > 0 ? '相同（乙更高）' : '相同（甲更高）'}。拖动滑块或点「统一等权」观察何时跨零。</div>
                </div>
              )
            ) : (
              <div className="flip-note" role="alert">
                <span aria-hidden style={{ fontSize: 18 }}>⚠</span>
                <div>
                  有给了正权重的起点组过关率不可算，加权结果暂不可用：
                  {lab.blockers.slice(0, 2).map((b) => <div key={b.gid}>· {b.name}：{b.text}</div>)}
                </div>
              </div>
            )}
            <div className="chart-note" style={{ marginTop: 12 }}>
              <strong>并排看什么：</strong>左栏是表里原始计数（甲、乙各用各的真实人数权重）；右栏是同一批组率套上你在左侧设定的权重。
              两栏的柱轴都是 0–100%，可以直接比。
            </div>
            <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={() => openTrace(labTrace(scene, lab))}>
              查看替换权重的计算明细
            </button>
          </div>
        </div>

        <div className="compare-grid">
          <ComparePanel
            title="原始计数结果（各自真实权重）"
            variant="orig"
            rateA={analysis.totals.A.rate}
            rateB={analysis.totals.B.rate}
            deltaPp={analysis.deltaPp}
            precision={scene.precision}
          >
            <button className="btn btn-sm btn-ghost" onClick={() => openTrace(totalTrace(analysis, 'A'))}>甲明细</button>
            <button className="btn btn-sm btn-ghost" onClick={() => openTrace(totalTrace(analysis, 'B'))}>乙明细</button>
          </ComparePanel>
          <ComparePanel
            title="替换权重后结果（你的 w）"
            variant="new"
            rateA={lab.rateA}
            rateB={lab.rateB}
            deltaPp={lab.deltaPp}
            precision={scene.precision}
          >
            {lab.blockers.length > 0 ? (
              <div className="cell-msg" style={{ color: 'var(--err-text)' }}>⚠ {lab.blockers.length} 个权重项的数据不可算，结果暂缺</div>
            ) : (
              <button className="btn btn-sm btn-a" onClick={() => openTrace(labTrace(scene, lab))}>加权公式明细</button>
            )}
          </ComparePanel>
        </div>

        <div className="compare-table-wrap">
          <table className="compare-table">
            <thead>
              <tr>
                <th>指标</th>
                <th className="col-orig">原始计数（真实权重）</th>
                <th className="col-new">替换权重（自定义 w）</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="row-label">做法甲整体过关率</td>
                <td className="col-orig">{fmtPct(analysis.totals.A.rate, 2)}<span className="card-sub" style={{ marginLeft: 8 }}>{analysis.totals.A.P}/{analysis.totals.A.N}</span></td>
                <td className="col-new">{fmtPct(lab.rateA, 2)}</td>
              </tr>
              <tr>
                <td className="row-label">做法乙整体过关率</td>
                <td className="col-orig">{fmtPct(analysis.totals.B.rate, 2)}<span className="card-sub" style={{ marginLeft: 8 }}>{analysis.totals.B.P}/{analysis.totals.B.N}</span></td>
                <td className="col-new">{fmtPct(lab.rateB, 2)}</td>
              </tr>
              <tr>
                <td className="row-label">差值（乙 − 甲）</td>
                <td className="col-orig"><strong>{fmtPp(analysis.deltaPp, 2)}</strong></td>
                <td className="col-new"><strong>{fmtPp(lab.deltaPp, 2)}</strong>{lab.flip ? <span className="badge badge-err" style={{ marginLeft: 8 }}>跨零反转</span> : null}</td>
              </tr>
              <tr>
                <td className="row-label">权重来源</td>
                <td className="col-orig">甲：nₐ₉/Nₐ；乙：n_b₉/N_b（各自不同）</td>
                <td className="col-new">{scene.groups.map((g, i) => `${g.name.replace(/起点组|组/g, '').trim() || g.name} ${(lab.weightPct[i] ?? 0).toFixed(1)}%`).join(' · ')}</td>
              </tr>
              <tr>
                <td className="row-label">分母 / 队列</td>
                <td className="col-orig">甲 N={fmtInt(analysis.totals.A.N)}；乙 N={fmtInt(analysis.totals.B.N)}</td>
                <td className="col-new">{lab.cohortN === null ? '队列人数无效' : `标准队列 N*=${fmtInt(lab.cohortN)}（虚构）`}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

/* ============================================================
 * 区块五：三个练习
 * ============================================================ */

export function ExercisesSection({ actions }: { actions: SceneActions }) {
  return (
    <section className="lesson-section" id="exercises">
      <SectionHead num="05" title="三个练习：普通方向、聚合相反、被舍入盖掉的差距"
        sub="每张练习卡都可一键载入配套的虚构数据；载入后图表、状态卡片与计算明细全部由同一组计数重新生成。" />
      <div className="exercise-grid">
        {EXERCISES.map((ex, i) => (
          <article className="exercise-card" key={ex.id}>
            <span className={`badge ${i === 1 ? 'badge-err' : i === 2 ? 'badge-warn' : 'badge-ok'} ex-tag`}>
              练习 {['一', '二', '三'][i]}
            </span>
            <h3>{['普通方向：合起来也一致', '聚合方向相反：辛普森悖论', '差距被四舍五入盖掉'][i]}</h3>
            <p className="ex-goal">{ex.goal}</p>
            <ol className="exercise-steps">
              {ex.steps.map((s, j) => <li key={j}>{s}</li>)}
            </ol>
            <div className="ex-observe">
              <strong>预期看到</strong>
              {ex.observe}
            </div>
            <button className={`btn ${i === 1 ? 'btn-b' : 'btn-primary'}`} onClick={() => actions.loadPreset(ex.id)}>
              载入这组练习数据 →
            </button>
          </article>
        ))}
      </div>
      <div className="card" style={{ marginTop: 16, padding: '16px 22px', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 14 }}>还有两个边界场景：</strong>
        <span className="card-sub">「整体完全相同」用于认识精确相等的独立状态；「异常与小样本」集中演示 n 很小、分母为 0、过关数越界。</span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-sm" onClick={() => actions.loadPreset('equal')}>载入 · 完全相同</button>
          <button className="btn btn-sm" onClick={() => actions.loadPreset('errors')}>载入 · 异常与小样本</button>
        </span>
      </div>
    </section>
  );
}

/* ============================================================
 * 区块六：导出 / 导入 / 完整计算明细
 * ============================================================ */

export function ExportImportSection({ actions }: { actions: SceneActions }) {
  const [status, setStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [dragging, setDragging] = useState(false);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const res = await actions.importFile(file);
    setStatus({ kind: res.ok ? 'ok' : 'err', text: res.message });
  };

  return (
    <section className="lesson-section" id="io">
      <SectionHead num="06" title="导出可重开的一组数与计算明细"
        sub="导出的 JSON 同时包含原始计数、权重设置和完整计算结果；把文件重新导入（或打开复制出的链接）即可恢复场景，图表与说明都从同一数据重算，不会出现图文不一致。" />
      <div className="io-grid">
        <div className="card io-panel">
          <div className="card-title">导出与分享</div>
          <p>JSON 文件里有：每个起点组两种做法的尝试数 / 过关数、纳入开关、权重与锁定、显示精度，以及每个比例的精确分数、整体求和、差值、分解和替换权重结果。</p>
          <div className="btn-row">
            <button className="btn btn-primary" onClick={actions.exportScene}>⬇ 下载场景 JSON（含计算明细）</button>
            <button className="btn" onClick={actions.copyJson}>复制场景 JSON</button>
            <button className="btn" onClick={actions.copyLink}>复制可重开链接</button>
          </div>
          <p className="card-sub">页面也会自动把当前场景保存在本浏览器；刷新后继续。所有数据均为虚构数字。</p>
        </div>

        <div className="card io-panel">
          <div className="card-title">重新打开一个场景</div>
          <div
            className={`file-drop ${dragging ? 'drag' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); handleFile(e.dataTransfer.files?.[0]); }}
          >
            把导出的 <strong>.json</strong> 拖到这里，或
            <label className="file-label">
              点击选择文件
              <input type="file" accept="application/json,.json" onChange={(e) => handleFile(e.target.files?.[0])} />
            </label>
          </div>
          {status ? <div className={`io-status show ${status.kind}`} role="status">{status.text}</div> : null}
          <p className="card-sub">导入后会自动校验结构并重新计算；文件名建议保留导出时的 <code>simpson-scene-*.json</code>。</p>
        </div>
      </div>
    </section>
  );
}

/* ---------------- 页面底部的完整计算明细 ---------------- */

export function CalcDetailsSection({ scene, analysis }: { scene: Scene; analysis: Analysis }) {
  return (
    <section className="lesson-section" id="calc">
      <details className="calc-details">
        <summary>完整计算明细：每一个比例、每一笔求和（与点击 ⓘ 看到的内容相同）</summary>
        <div className="calc-block">
          {scene.groups.map((g) => (
            <div key={g.id}>
              <h4><span className="group-color-dot" style={{ display: 'inline-block', marginRight: 8, background: `var(--g${g.colorSlot})` }} />{g.name}{g.included ? '' : '（已排除出整体）'}</h4>
              {(['A', 'B'] as MethodId[]).map((m) => {
                const cell = evalCell(g[m]);
                return (
                  <div className="calc-line" key={m}>
                    <span className="badge" style={{ color: `var(--c-${m.toLowerCase()})`, background: `var(--tint-${m.toLowerCase()})` }}>{METHODS.find((x) => x.id === m)!.name}</span>
                    <span className="cl-formula">{g[m].p || '?'} ÷ {g[m].n || '?'} {cell.frac ? `= ${cell.frac.num}/${cell.frac.den}` : ''}</span>
                    <span className="cl-result">{cell.rate !== null ? `${fmtPct(cell.rate, 4)}（${(cell.rate * 100).toFixed(2)}%）` : '不可算'}</span>
                  </div>
                );
              })}
              {analysis.groups.find((x) => x.group.id === g.id)?.deltaPp !== null ? (
                <div className="calc-line">
                  <span className="badge badge-info">组内差</span>
                  <span className="cl-formula">乙率 − 甲率（精确分数相减）</span>
                  <span className="cl-result">{fmtPp(analysis.groups.find((x) => x.group.id === g.id)?.deltaPp ?? null, 2)}</span>
                </div>
              ) : null}
            </div>
          ))}

          <h4>整体（按纳入组求和）</h4>
          <TraceView trace={totalTrace(analysis, 'A')} />
          <TraceView trace={totalTrace(analysis, 'B')} />
          <TraceView trace={deltaTrace(analysis)} />

          <h4>权重实验室（替换权重）</h4>
          <TraceView trace={labTrace(scene, analysis.lab)} />
        </div>
      </details>
    </section>
  );
}
