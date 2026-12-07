import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BeltView, EventList, JamPanel } from './BeltView';
import { simulate, prefixMatches, prefixSignature } from './sim/engine';
import type { ExitClosure, ExitId, Lane, Spec, StepEvent } from './sim/types';
import { SCENARIOS, cloneSpec, scenarioById } from './scenarios';
import { makeTagResolver, summarizeBags } from './report';
import { modeLabel } from './format';

interface EditLogEntry {
  id: number;
  kind: 'closure-add' | 'closure-edit' | 'closure-remove' | 'delivery-add';
  text: string;
  anchor: number;
  prefixOk: boolean;
  signature: string;
}

interface Snapshot {
  run: ReturnType<typeof simulate>;
  step: number;
}

interface CompareStats {
  tag: number;
  lane: Lane;
  route: ExitId;
  entryQueue: number;
  beltStop: number;
  exitWait: number;
  depart: number | null;
}

function collectStats(run: ReturnType<typeof simulate>): CompareStats[] {
  return run.bags.map((b) => ({
    tag: b.tag,
    lane: b.lane,
    route: b.route,
    entryQueue: b.entryQueueSteps,
    beltStop: b.beltStopSteps,
    exitWait: b.exitWaitSteps,
    depart: b.departedStep,
  }));
}

function sumWait(rows: CompareStats[]): { entryQueue: number; beltStop: number; exitWait: number; total: number } {
  const entryQueue = rows.reduce((s, r) => s + r.entryQueue, 0);
  const beltStop = rows.reduce((s, r) => s + r.beltStop, 0);
  const exitWait = rows.reduce((s, r) => s + r.exitWait, 0);
  return { entryQueue, beltStop, exitWait, total: entryQueue + beltStop + exitWait };
}

export function App() {
  const [scenarioId, setScenarioId] = useState(SCENARIOS[0].id);
  const [spec, setSpec] = useState<Spec>(() => cloneSpec(scenarioById(SCENARIOS[0].id).spec));
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(700);
  const [selectedBag, setSelectedBag] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [editLog, setEditLog] = useState<EditLogEntry[]>([]);
  const [traceTag, setTraceTag] = useState<number | null>(null);
  const editSeq = useRef(1);
  const runRef = useRef<ReturnType<typeof simulate> | null>(null);

  const run = useMemo(() => simulate(spec), [spec]);
  runRef.current = run;
  const maxStep = spec.horizon;
  const frame = run.frames[Math.min(step, maxStep)] ?? run.frames[0];
  const tagOf = useMemo(() => makeTagResolver(spec), [spec]);
  const scenario = scenarioById(scenarioId);

  const loadScenario = useCallback((id: string) => {
    const sc = scenarioById(id);
    setScenarioId(id);
    setSpec(cloneSpec(sc.spec));
    setStep(0);
    setPlaying(false);
    setSnapshot(null);
    setEditLog([]);
    setSelectedBag(null);
    setTraceTag(null);
    editSeq.current = 1;
  }, []);

  useEffect(() => {
    if (!playing) return;
    if (step >= maxStep) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setStep((s) => {
        const next = Math.min(s + 1, maxStep);
        if (runRef.current) setSnapshot({ run: runRef.current, step: next });
        return next;
      });
    }, speed);
    return () => window.clearTimeout(timer);
  }, [playing, step, speed, maxStep]);

  const goStep = (next: number) => {
    const clamped = Math.max(0, Math.min(maxStep, next));
    setStep(clamped);
    setPlaying(false);
    // 每次手动走到某一步都记下当时的整段走法，后续改未来时可对照它。
    setSnapshot({ run, step: clamped });
  };

  /** 倒回某一步：先把当时的整段实际走法记成快照，再改未来时用它校验前段。 */
  const beginRewind = (k: number) => {
    const clamped = Math.max(0, Math.min(maxStep, k));
    setStep(clamped);
    setPlaying(false);
    setSnapshot({ run, step: clamped });
  };

  const recordRun = (kind: EditLogEntry['kind'], text: string, nextSpec: Spec) => {
    const baseRun = run;
    const anchorStep = snapshot ? snapshot.step : step;
    const nextRun = simulate(nextSpec);
    const reference = snapshot ? snapshot.run : baseRun;
    const ok = prefixMatches(reference, nextRun, anchorStep);
    setSpec(nextSpec);
    setEditLog((log) => [
      {
        id: editSeq.current++,
        kind,
        text,
        anchor: anchorStep,
        prefixOk: ok,
        signature: nextRun.signature,
      },
      ...log,
    ]);
  };

  const changeMode = (mode: Spec['mode']) => {
    if (mode === spec.mode) return;
    setSpec((s) => cloneSpec(s, mode));
    setPlaying(false);
    // 换规则后停在同一观察步上，方便直接对比两种并流方式；编辑基准重新从这里开始。
    setSnapshot(null);
  };

  const addDelivery = (lane: Lane, tag: number, atStep: number) => {
    if (atStep <= step) return;
    const nextSpec: Spec = {
      ...spec,
      horizon: Math.max(spec.horizon, atStep + 8),
      deliveries: [
        ...spec.deliveries,
        { id: `${lane}${atStep}-${tag}-x${editSeq.current}`, lane, tag, step: atStep },
      ],
    };
    recordRun('delivery-add', `${lane} 侧第 ${atStep} 步补投 ${tag} 号`, nextSpec);
  };

  const addClosure = (exit: ExitId, from: number, to: number) => {
    if (from <= step) return;
    const nextSpec: Spec = {
      ...spec,
      horizon: Math.max(spec.horizon, to + 6),
      closures: [...spec.closures, { id: `C${editSeq.current}-${exit}`, exit, fromStep: from, toStep: to }],
    };
    recordRun('closure-add', `${exit} 第 ${from}–${to} 步封闭`, nextSpec);
  };

  const editClosure = (id: string, from: number, to: number) => {
    const target = spec.closures.find((c) => c.id === id);
    if (!target || target.fromStep <= step || from <= step) return;
    const nextSpec: Spec = {
      ...spec,
      horizon: Math.max(spec.horizon, to + 6),
      closures: spec.closures.map((c) => (c.id === id ? { ...c, fromStep: from, toStep: to } : c)),
    };
    recordRun('closure-edit', `${target.exit} 封闭改为第 ${from}–${to} 步`, nextSpec);
  };

  const removeClosure = (id: string) => {
    const target = spec.closures.find((c) => c.id === id);
    if (!target || target.fromStep <= step) return;
    const nextSpec: Spec = { ...spec, closures: spec.closures.filter((c) => c.id !== id) };
    recordRun('closure-remove', `撤销 ${target.exit} 第 ${target.fromStep}–${target.toStep} 步封闭`, nextSpec);
  };

  const fixedRun = useMemo(() => simulate(cloneSpec(spec, 'fixed')), [spec]);
  const altRun = useMemo(() => simulate(cloneSpec(spec, 'alternate')), [spec]);
  const fixedStats = useMemo(() => collectStats(fixedRun), [fixedRun]);
  const altStats = useMemo(() => collectStats(altRun), [altRun]);
  const fixedTotals = sumWait(fixedStats);
  const altTotals = sumWait(altStats);

  const summary = useMemo(
    () => summarizeBags(run.bags, run.frames.map((f) => f.events)),
    [run],
  );

  const trace = useMemo(() => {
    if (traceTag === null) return null;
    const bag = run.bags.find((b) => b.tag === traceTag);
    if (!bag) return null;
    const rows: Array<{ step: number; events: StepEvent[] }> = [];
    for (const f of run.frames) {
      const ev = f.events.filter((e) => e.bagId === bag.id);
      if (ev.length > 0) rows.push({ step: f.step, events: ev });
    }
    return { bag, rows };
  }, [run, traceTag]);

  const prefixState = useMemo(() => {
    if (!snapshot) return null;
    const k = snapshot.step;
    if (k >= run.frames.length || k >= snapshot.run.frames.length) return null;
    const ok = prefixMatches(snapshot.run, run, k);
    return {
      ok,
      k,
      before: prefixSignature(snapshot.run, k),
      after: prefixSignature(run, k),
    };
  }, [snapshot, run]);

  const determinism = useMemo(() => {
    const a = run;
    const b = simulate(structuredClone(spec));
    return { ok: a.signature === b.signature, sig: a.signature };
  }, [run, spec]);

  const tags = spec.deliveries.map((d) => d.tag).sort((a, b) => a - b);
  const maxTag = tags.length ? tags[tags.length - 1] : 0;
  const anchor = snapshot?.step ?? null;

  return (
    <div className="app">
      <header className="hero">
        <div>
          <p className="eyebrow">行李分流 · 两带并一</p>
          <h1>并流走格演示</h1>
          <p className="hero__sub">
            两条短传送带并成一条主干，经过分拣口后按牌号分开走两个出口。
            把出口临时挡住，就能看清堵塞怎么一步步顶回支路。
          </p>
        </div>
        <div className="hero__meta">
          <span className="badge">本地可暂停</span>
          <span className="badge">逐步可倒回</span>
          <span className="badge">同输入可复现</span>
        </div>
      </header>

      <section className="scenarios" aria-label="示例场景">
        {SCENARIOS.map((sc) => (
          <button
            key={sc.id}
            type="button"
            className={`scenario ${sc.id === scenarioId ? 'scenario--active' : ''}`}
            onClick={() => loadScenario(sc.id)}
          >
            <span className="scenario__name">{sc.name}</span>
            <span className="scenario__blurb">{sc.blurb}</span>
          </button>
        ))}
      </section>

      <section className="controls" aria-label="播放控制">
        <div className="control-group">
          <span className="control-label">汇合规则</span>
          <div className="segmented">
            {(['fixed', 'alternate'] as const).map((m) => (
              <button
                key={m}
                type="button"
                className={`seg ${spec.mode === m ? 'seg--active' : ''}`}
                onClick={() => changeMode(m)}
              >
                {modeLabel(m)}
              </button>
            ))}
          </div>
        </div>
        <div className="control-group">
          <span className="control-label">播放</span>
          <div className="transport">
            <button type="button" onClick={() => goStep(step - 1)} disabled={step === 0}>
              ‹ 退一步
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                if (step >= maxStep) {
                  setStep(0);
                  setPlaying(true);
                } else {
                  setPlaying((p) => !p);
                }
              }}
            >
              {playing ? '⏸ 暂停' : step >= maxStep ? '↺ 从头播放' : '▶ 播放'}
            </button>
            <button type="button" onClick={() => goStep(step + 1)} disabled={step >= maxStep}>
              进一步 ›
            </button>
          </div>
        </div>
        <div className="control-group">
          <span className="control-label">节拍</span>
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
            <option value={1100}>慢</option>
            <option value={700}>中</option>
            <option value={400}>快</option>
          </select>
        </div>
        <div className="control-group control-group--wide">
          <span className="control-label">倒回指定一步（记录该步之前的实际走法）</span>
          <div className="rewind">
            <input
              type="range"
              min={0}
              max={maxStep}
              value={step}
              onChange={(e) => beginRewind(Number(e.target.value))}
            />
            <div className="rewind__readout">
              第 <strong>{step}</strong> / {maxStep} 步
              {anchor !== null && (
                <span className="rewind__anchor"> · 编辑基准第 {anchor} 步</span>
              )}
            </div>
            <div className="rewind__badges">
              <span className={`chip ${frame.doors.E0.open ? 'chip--ok' : 'chip--warn'}`}>
                E0 {frame.doors.E0.open ? '畅通' : '封闭'}
              </span>
              <span className={`chip ${frame.doors.E1.open ? 'chip--ok' : 'chip--warn'}`}>
                E1 {frame.doors.E1.open ? '畅通' : '封闭'}
              </span>
              {frame.jams.length > 0 && <span className="chip chip--jam">堵链 {frame.jams.length} 条</span>}
              {frame.merge.mode === 'alternate' && (
                <span className="chip">下一步优先：{frame.merge.nextSide} 侧</span>
              )}
              {frame.merge.lastSide && (
                <span className="chip">最近并入：{frame.merge.lastSide} 侧</span>
              )}
            </div>
          </div>
        </div>
      </section>

      <div className="timeline" aria-label="逐步时间轴">
        {run.frames.map((f) => (
          <button
            key={f.step}
            type="button"
            className={[
              'tick',
              f.step === step ? 'tick--current' : '',
              f.jams.length ? 'tick--jam' : '',
              f.departedThisStep.length ? 'tick--done' : '',
              f.step < step ? 'tick--past' : '',
              f.step === anchor ? 'tick--anchor' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onClick={() => goStep(f.step)}
            title={`第 ${f.step} 步${f.jams.length ? ` · ${f.jams[0].rootText}` : ''}`}
          >
            {f.step}
          </button>
        ))}
      </div>

      <main className="layout">
        <div className="main-col">
          <section className="panel">
            <div className="panel__head">
              <h2>第 {frame.step} 步的格位</h2>
              <span className="panel__hint">每步下游先动、上游后动；本步才投放的不在本步前进。</span>
            </div>
            <BeltView frame={frame} tagOf={tagOf} selectedBag={selectedBag} onSelectBag={setSelectedBag} />
            {spec.mode === 'alternate' && (
              <div className="merge-note">
                <strong>轮流口径：</strong>
                只有真正有一件并入主干才把优先权交给另一侧；只有一侧有货时不空等，优先权留在实际通过的一侧。
                出口堵住导致本步没并成，不算轮换。
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel__head">
              <h2>本步动作与原因</h2>
              <span className="panel__hint">点行李牌可只看这一件。</span>
              {selectedBag && (
                <button type="button" className="link" onClick={() => setSelectedBag(null)}>
                  显示全部
                </button>
              )}
            </div>
            <EventList frame={frame} selectedBag={selectedBag} onSelectBag={setSelectedBag} />
          </section>

          <section className="panel">
            <div className="panel__head">
              <h2>堵塞传导</h2>
              <span className="panel__hint">从出口堵塞根沿主干向支路上游排，末尾就是最终卡住的支路。</span>
            </div>
            <JamPanel frame={frame} tagOf={tagOf} onSelectBag={setSelectedBag} />
          </section>
        </div>

        <aside className="side-col">
          <section className="panel panel--edit">
            <div className="panel__head">
              <h2>投放 / 封闭编辑</h2>
              <span className="panel__hint">
                暂停后给后几步补件、改未来封闭。编辑基准是第 <strong>{step}</strong> 步。
              </span>
            </div>
            <DeliveryForm
              key={`${scenarioId}-delivery`}
              disabled={playing}
              baseStep={step}
              maxTag={maxTag}
              onSubmit={addDelivery}
            />
            <ClosureForm
              key={`${scenarioId}-closure`}
              disabled={playing}
              baseStep={step}
              onSubmit={addClosure}
            />
            <div className="closure-list">
              {spec.closures.length === 0 && <p className="muted">当前没有封闭。</p>}
              {spec.closures.map((c) => (
                <ClosureRow
                  key={c.id}
                  closure={c}
                  editable={c.fromStep > step}
                  minFrom={step + 1}
                  onEdit={editClosure}
                  onRemove={removeClosure}
                />
              ))}
            </div>
            {prefixState && (
              <div className={`prefix ${prefixState.ok ? 'prefix--ok' : 'prefix--bad'}`}>
                {prefixState.ok ? (
                  <>
                    第 0–{prefixState.k} 步与编辑前逐帧一致，之前那段实际走法和轮换状态都保留了。
                    <br />
                    <code>{prefixState.before}</code> = <code>{prefixState.after}</code>
                  </>
                ) : (
                  <>警告：第 0–{prefixState.k} 步与编辑前不一致。</>
                )}
              </div>
            )}
            <div className="determinism">
              <span>同输入从头重放：{determinism.ok ? '逐步一致' : '不一致'}</span>
              <code>{determinism.sig}</code>
            </div>
            {editLog.length > 0 && (
              <ul className="editlog">
                {editLog.map((entry) => (
                  <li key={entry.id}>
                    <span className={`editlog__mark ${entry.prefixOk ? 'ok' : 'bad'}`}>
                      {entry.prefixOk ? `前 ${entry.anchor} 步保留` : '前段变化'}
                    </span>
                    <span>{entry.text}</span>
                    <code>{entry.signature}</code>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <div className="panel__head">
              <h2>两种汇合规则等待对照</h2>
              <span className="panel__hint">同一投放与封闭，仅换汇合规则重跑。</span>
            </div>
            <p className="compare__lead">{scenario.blurb}</p>
            <div className="compare__totals">
              <div>
                <span>固定优先 总等待</span>
                <strong>{fixedTotals.total}</strong>
                <small>
                  入口 {fixedTotals.entryQueue} · 带停 {fixedTotals.beltStop} · 出口 {fixedTotals.exitWait}
                </small>
              </div>
              <div>
                <span>双方轮流 总等待</span>
                <strong>{altTotals.total}</strong>
                <small>
                  入口 {altTotals.entryQueue} · 带停 {altTotals.beltStop} · 出口 {altTotals.exitWait}
                </small>
              </div>
              <div className="compare__delta">
                <span>固定 − 轮流</span>
                <strong>{fixedTotals.total - altTotals.total}</strong>
                <small>{fixedTotals.total === altTotals.total ? '总量相同，看分摊' : '固定更慢'}</small>
              </div>
            </div>
            <table className="report report--compare">
              <thead>
                <tr>
                  <th>牌号</th>
                  <th>侧</th>
                  <th>固定 入口/带停/出口</th>
                  <th>轮流 入口/带停/出口</th>
                  <th>等待差</th>
                </tr>
              </thead>
              <tbody>
                {tags.map((tag) => {
                  const f = fixedStats.find((r) => r.tag === tag);
                  const a = altStats.find((r) => r.tag === tag);
                  if (!f || !a) return null;
                  const diff = f.entryQueue + f.beltStop + f.exitWait - (a.entryQueue + a.beltStop + a.exitWait);
                  return (
                    <tr key={tag} className={diff !== 0 ? 'report__row--diff' : ''}>
                      <td>{tag}</td>
                      <td>{f.lane}</td>
                      <td>
                        {f.entryQueue}/{f.beltStop}/{f.exitWait}
                      </td>
                      <td>
                        {a.entryQueue}/{a.beltStop}/{a.exitWait}
                      </td>
                      <td>{diff === 0 ? '—' : `${diff > 0 ? '+' : ''}${diff}`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="muted">
              无封闭时两种规则的总等待往往一样，但分摊不同：固定优先时 B 侧单独承担全部让行，
              轮流时等待摊在两侧。带封闭的示例（第 2 个）总等待也会拉开差距。
            </p>
          </section>

          <section className="panel">
            <div className="panel__head">
              <h2>按牌号结算</h2>
              <span className="panel__hint">入口排队、带上停住、分拣口等出口分开计步。</span>
            </div>
            <table className="report">
              <thead>
                <tr>
                  <th>牌号</th>
                  <th>侧</th>
                  <th>出口</th>
                  <th>入口等待</th>
                  <th>带上前进</th>
                  <th>带上停住</th>
                  <th>出口等待</th>
                  <th>入格→离场</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {summary.map((b) => (
                  <tr key={b.tag} className={b.finished ? '' : 'report__row--open'}>
                    <td>{b.tag}</td>
                    <td>{b.lane}</td>
                    <td>{b.route}</td>
                    <td>{b.entryQueueSteps}</td>
                    <td>{b.beltMoveSteps}</td>
                    <td>{b.beltStopSteps}</td>
                    <td>{b.exitWaitSteps}</td>
                    <td>
                      {b.entryStep ?? '—'} → {b.departStep ?? '—'}
                    </td>
                    <td>{b.finished ? '已离场' : '未离场'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="report__sum">
              合计：入口等待 {summary.reduce((n, b) => n + b.entryQueueSteps, 0)} 步 · 带上停住{' '}
              {summary.reduce((n, b) => n + b.beltStopSteps, 0)} 步 · 出口等待{' '}
              {summary.reduce((n, b) => n + b.exitWaitSteps, 0)} 步 · 带上前进{' '}
              {summary.reduce((n, b) => n + b.beltMoveSteps, 0)} 步 · 已离场{' '}
              {summary.filter((b) => b.finished).length}/{summary.length} 件
            </p>
            <div className="trace">
              <label>
                按牌号查过程：
                <select
                  value={traceTag ?? ''}
                  onChange={(e) => setTraceTag(e.target.value === '' ? null : Number(e.target.value))}
                >
                  <option value="">选择牌号</option>
                  {tags.map((t) => (
                    <option key={t} value={t}>
                      {t} 号（{t % 2 === 0 ? 'E0' : 'E1'}）
                    </option>
                  ))}
                </select>
              </label>
              {trace && (
                <ul className="trace__list">
                  {trace.rows.map((row) => (
                    <li key={row.step}>
                      <span className="trace__step">第 {row.step} 步</span>
                      {row.events.map((e, i) => (
                        <span key={i} className="trace__event">
                          {e.action === 'moved'
                            ? `${e.from}→${e.to}`
                            : e.action === 'stopped'
                              ? `停在 ${e.cell}：${e.reason}`
                              : e.action === 'inserted'
                                ? `进入 ${e.cell}`
                                : e.action === 'departed'
                                  ? `从 ${e.cell} 离场`
                                  : e.reason ?? '入口等待'}
                        </span>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </aside>
      </main>

      <footer className="foot">
        <span>
          简化模型：格位互斥、汇合口单件放行、分拣按牌号固定路由（偶数→E0，奇数→E1）。
        </span>
      </footer>
    </div>
  );
}

function DeliveryForm(props: {
  disabled: boolean;
  baseStep: number;
  maxTag: number;
  onSubmit: (lane: Lane, tag: number, step: number) => void;
}) {
  const { disabled, baseStep, maxTag, onSubmit } = props;
  const [lane, setLane] = useState<Lane>('A');
  const [tag, setTag] = useState(maxTag + 1);
  const [atStep, setAtStep] = useState(baseStep + 1);

  useEffect(() => {
    setAtStep((s) => Math.max(s, baseStep + 1));
  }, [baseStep]);

  return (
    <div className="form">
      <span className="form__title">补一件投放</span>
      <div className="form__row">
        <label>
          侧
          <select value={lane} onChange={(e) => setLane(e.target.value as Lane)} disabled={disabled}>
            <option value="A">A</option>
            <option value="B">B</option>
          </select>
        </label>
        <label>
          牌号
          <input
            type="number"
            min={1}
            max={99}
            value={tag}
            disabled={disabled}
            onChange={(e) => setTag(Number(e.target.value))}
          />
        </label>
        <label>
          投放步
          <input
            type="number"
            min={baseStep + 1}
            value={atStep}
            disabled={disabled}
            onChange={(e) => setAtStep(Number(e.target.value))}
          />
        </label>
        <button
          type="button"
          className="primary"
          disabled={disabled || atStep <= baseStep}
          onClick={() => {
            onSubmit(lane, tag, atStep);
            setTag((t) => t + 2);
          }}
        >
          补投
        </button>
      </div>
      <span className="form__note">
        牌号决定出口：偶数 → E0，奇数 → E1。投放步必须晚于第 {baseStep} 步。
      </span>
      {disabled && <span className="form__note form__note--warn">播放中先暂停再编辑。</span>}
    </div>
  );
}

function ClosureForm(props: {
  disabled: boolean;
  baseStep: number;
  onSubmit: (exit: ExitId, from: number, to: number) => void;
}) {
  const { disabled, baseStep, onSubmit } = props;
  const [exit, setExit] = useState<ExitId>('E0');
  const [from, setFrom] = useState(baseStep + 1);
  const [to, setTo] = useState(baseStep + 3);

  useEffect(() => {
    setFrom((f) => Math.max(f, baseStep + 1));
    setTo((t) => Math.max(t, baseStep + 3));
  }, [baseStep]);

  return (
    <div className="form">
      <span className="form__title">安排临时封闭</span>
      <div className="form__row">
        <label>
          出口
          <select value={exit} onChange={(e) => setExit(e.target.value as ExitId)} disabled={disabled}>
            <option value="E0">E0</option>
            <option value="E1">E1</option>
          </select>
        </label>
        <label>
          从步
          <input
            type="number"
            min={baseStep + 1}
            value={from}
            disabled={disabled}
            onChange={(e) => setFrom(Number(e.target.value))}
          />
        </label>
        <label>
          到步
          <input
            type="number"
            min={from}
            value={to}
            disabled={disabled}
            onChange={(e) => setTo(Number(e.target.value))}
          />
        </label>
        <button
          type="button"
          className="primary"
          disabled={disabled || from <= baseStep}
          onClick={() => onSubmit(exit, from, Math.max(from, to))}
        >
          加上
        </button>
      </div>
      <span className="form__note">封闭只能从第 {baseStep + 1} 步起，不改已走过的段落。</span>
    </div>
  );
}

function ClosureRow(props: {
  closure: ExitClosure;
  editable: boolean;
  minFrom: number;
  onEdit: (id: string, from: number, to: number) => void;
  onRemove: (id: string) => void;
}) {
  const { closure, editable, minFrom, onEdit, onRemove } = props;
  const [from, setFrom] = useState(closure.fromStep);
  const [to, setTo] = useState(closure.toStep);
  const canApply = editable && from >= minFrom && to >= from;

  useEffect(() => {
    setFrom(closure.fromStep);
    setTo(closure.toStep);
  }, [closure.fromStep, closure.toStep]);

  return (
    <div className={`closure-row ${editable ? '' : 'closure-row--locked'}`}>
      <span className={`closure-row__exit closure-row__exit--${closure.exit}`}>{closure.exit}</span>
      <input
        type="number"
        min={minFrom}
        value={from}
        disabled={!editable}
        onChange={(e) => setFrom(Number(e.target.value))}
      />
      <span>–</span>
      <input
        type="number"
        min={from}
        value={to}
        disabled={!editable}
        onChange={(e) => setTo(Number(e.target.value))}
      />
      <button
        type="button"
        disabled={!canApply}
        onClick={() => onEdit(closure.id, from, Math.max(from, to))}
      >
        改
      </button>
      <button type="button" disabled={!editable} onClick={() => onRemove(closure.id)}>
        撤
      </button>
      {!editable && <span className="closure-row__lock">已走过</span>}
    </div>
  );
}
