import { useEffect, useMemo, useState } from 'react';
import { DRAWINGS, DEFAULT_CHAINS } from './drawings';
import type { ChainDef, DimOverride, Drawing, Scenario } from './model';
import {
  computeChain,
  compareChains,
  findPath,
  resolveDim,
  type ChainResult,
} from './calc';
import { formatMm } from './exact';

const STORAGE_KEY = 'tol-chain-workbench-v1';

interface PersistState {
  drawingId: string;
  decimals: number;
  scenarios: Scenario[];
  activeScenarioId: string;
  chains: ChainDef[];
}

let uidCounter = 0;
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(uidCounter++).toString(36)}`;

function seedState(): PersistState {
  return {
    drawingId: DRAWINGS[0].id,
    decimals: 3,
    scenarios: [{ id: 'base', name: '原始方案', parentId: null, overrides: {} }],
    activeScenarioId: 'base',
    chains: DEFAULT_CHAINS.map(c => ({ ...c })),
  };
}

function loadState(): PersistState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return seedState();
    const s = JSON.parse(raw) as PersistState;
    if (!DRAWINGS.some(d => d.id === s.drawingId)) return seedState();
    if (!Array.isArray(s.scenarios) || s.scenarios.length === 0) return seedState();
    if (!s.scenarios.some(x => x.id === s.activeScenarioId)) s.activeScenarioId = s.scenarios[0].id;
    return { ...seedState(), ...s };
  } catch {
    return seedState();
  }
}

const fmt = (v: bigint | undefined, decimals: number) =>
  v === undefined ? '—' : formatMm(v, decimals);

function featLabel(drawing: Drawing, id: string) {
  return drawing.features.find(f => f.id === id)?.label ?? id;
}

function chainName(drawing: Drawing, c: ChainDef) {
  return `${featLabel(drawing, c.from)} → ${featLabel(drawing, c.to)}`;
}

function JudgeBadge({ r }: { r: ChainResult }) {
  if (!r.complete) return <span className="badge warn">缺值</span>;
  if (r.judgment === 'OK') return <span className="badge ok">合格</span>;
  if (r.judgment === 'NG') return <span className="badge ng">超差</span>;
  return <span className="badge ok">完整</span>;
}

export default function App() {
  const [state, setState] = useState<PersistState>(loadState);
  const [selectedChainId, setSelectedChainId] = useState<string | null>(null);
  const [flashDim, setFlashDim] = useState<string | null>(null);
  const [newChain, setNewChain] = useState({ from: '', to: '', specMin: '', specMax: '' });

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  const drawing = DRAWINGS.find(d => d.id === state.drawingId) ?? DRAWINGS[0];
  const active = state.scenarios.find(s => s.id === state.activeScenarioId) ?? state.scenarios[0];
  const parent = active.parentId
    ? state.scenarios.find(s => s.id === active.parentId) ?? null
    : null;
  const drawingChains = state.chains.filter(c => c.drawingId === drawing.id);
  const results = useMemo(
    () => new Map(drawingChains.map(c => [c.id, computeChain(drawing, c, active.overrides)])),
    [drawingChains, drawing, active],
  );
  const selectedChain =
    drawingChains.find(c => c.id === selectedChainId) ?? drawingChains[0] ?? null;

  const patch = (p: Partial<PersistState>) => setState(s => ({ ...s, ...p }));

  const mutateScenario = (fn: (sc: Scenario) => Scenario) =>
    setState(s => ({
      ...s,
      scenarios: s.scenarios.map(x => (x.id === s.activeScenarioId ? fn(x) : x)),
    }));

  const setOverride = (dimId: string, field: keyof DimOverride, value: string) =>
    mutateScenario(sc => {
      const overrides = { ...sc.overrides };
      const cur: DimOverride = { ...(overrides[dimId] ?? {}) };
      if (value === '') delete cur[field];
      else cur[field] = value;
      if (Object.keys(cur).length === 0) delete overrides[dimId];
      else overrides[dimId] = cur;
      return { ...sc, overrides };
    });

  const resetDim = (dimId: string) =>
    mutateScenario(sc => {
      const overrides = { ...sc.overrides };
      delete overrides[dimId];
      return { ...sc, overrides };
    });

  const copyScenario = () => {
    const ns: Scenario = {
      id: uid('sc'),
      name: `试算方案 ${state.scenarios.length}`,
      parentId: active.id,
      overrides: JSON.parse(JSON.stringify(active.overrides)),
    };
    setState(s => ({ ...s, scenarios: [...s.scenarios, ns], activeScenarioId: ns.id }));
  };

  const addChain = () => {
    if (!newChain.from || !newChain.to || newChain.from === newChain.to) return;
    const c: ChainDef = {
      id: uid('c'),
      drawingId: drawing.id,
      from: newChain.from,
      to: newChain.to,
      specMin: newChain.specMin.trim() || undefined,
      specMax: newChain.specMax.trim() || undefined,
    };
    patch({ chains: [...state.chains, c] });
    setSelectedChainId(c.id);
  };

  const removeChain = (id: string) =>
    patch({ chains: state.chains.filter(c => c.id !== id) });

  const locateDim = (dimId: string) => {
    setFlashDim(dimId);
    document.getElementById(`dim-row-${dimId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(() => setFlashDim(f => (f === dimId ? null : f)), 2200);
  };

  return (
    <div className="app">
      <header>
        <h1>尺寸链核算台</h1>
        <label>
          练习图
          <select value={drawing.id} onChange={e => patch({ drawingId: e.target.value })}>
            {DRAWINGS.map(d => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
        </label>
        <label>
          试算方案
          <select
            value={active.id}
            onChange={e => patch({ activeScenarioId: e.target.value })}
          >
            {state.scenarios.map(s => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </label>
        <button onClick={copyScenario}>复制当前方案做对比</button>
        <label>
          小数位
          <select value={state.decimals} onChange={e => patch({ decimals: Number(e.target.value) })}>
            {[2, 3, 4, 6].map(d => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </label>
        <span className="hint">结果单位 mm · 判定按精确值，与显示位数无关 · 1 in = 25.4 mm</span>
      </header>

      <div className="body">
        <aside>
          <section className="newchain">
            <h2>新建尺寸链</h2>
            <label>
              起点
              <select value={newChain.from} onChange={e => setNewChain({ ...newChain, from: e.target.value })}>
                <option value="">选择…</option>
                {drawing.features.map(f => (
                  <option key={f.id} value={f.id}>{f.label}</option>
                ))}
              </select>
            </label>
            <label>
              终点
              <select value={newChain.to} onChange={e => setNewChain({ ...newChain, to: e.target.value })}>
                <option value="">选择…</option>
                {drawing.features.map(f => (
                  <option key={f.id} value={f.id}>{f.label}</option>
                ))}
              </select>
            </label>
            <label>
              要求下限 mm（可空）
              <input value={newChain.specMin} onChange={e => setNewChain({ ...newChain, specMin: e.target.value })} placeholder="如 64.85" />
            </label>
            <label>
              要求上限 mm（可空）
              <input value={newChain.specMax} onChange={e => setNewChain({ ...newChain, specMax: e.target.value })} placeholder="如 65.15" />
            </label>
            <button onClick={addChain} disabled={!newChain.from || !newChain.to || newChain.from === newChain.to}>
              添加尺寸链
            </button>
          </section>

          <section>
            <h2>尺寸链</h2>
            {drawingChains.length === 0 && <p className="note">还没有链，先在上方新建。</p>}
            {drawingChains.map(c => {
              const r = results.get(c.id)!;
              return (
                <div
                  key={c.id}
                  className={`chain-item ${selectedChain?.id === c.id ? 'selected' : ''}`}
                  onClick={() => setSelectedChainId(c.id)}
                >
                  <div className="chain-head">
                    <strong>{chainName(drawing, c)}</strong>
                    <JudgeBadge r={r} />
                    <button
                      className="link"
                      onClick={e => {
                        e.stopPropagation();
                        removeChain(c.id);
                      }}
                    >
                      删除
                    </button>
                  </div>
                  <div className="vals num">
                    {r.pathFound
                      ? r.complete
                        ? `名义 ${fmt(r.nominal, state.decimals)} · ${fmt(r.min, state.decimals)} ~ ${fmt(r.max, state.decimals)}`
                        : `缺：${r.missingSummary.join('；')}`
                      : '两点间没有连通的尺寸链'}
                  </div>
                </div>
              );
            })}
          </section>
        </aside>

        <main>
          <p className="note">{drawing.note}</p>
          <DimTable
            drawing={drawing}
            overrides={active.overrides}
            flashDim={flashDim}
            onOverride={setOverride}
            onReset={resetDim}
          />
          {selectedChain && results.get(selectedChain.id) && (
            <ChainCard
              drawing={drawing}
              chain={selectedChain}
              result={results.get(selectedChain.id)!}
              decimals={state.decimals}
            />
          )}
          <ComparePanel
            drawing={drawing}
            chains={drawingChains}
            overrides={active.overrides}
            decimals={state.decimals}
          />
          <DiffPanel
            drawing={drawing}
            chains={drawingChains}
            active={active}
            parent={parent}
            decimals={state.decimals}
            onLocate={locateDim}
          />
        </main>
      </div>
    </div>
  );
}

function DimTable({
  drawing,
  overrides,
  flashDim,
  onOverride,
  onReset,
}: {
  drawing: Drawing;
  overrides: Record<string, DimOverride>;
  flashDim: string | null;
  onOverride: (dimId: string, field: keyof DimOverride, value: string) => void;
  onReset: (dimId: string) => void;
}) {
  const cell = (dimId: string, field: keyof DimOverride, base: string | undefined) => {
    const ov = overrides[dimId];
    const isOv = ov?.[field] !== undefined;
    return (
      <td>
        <input
          value={ov?.[field] ?? base ?? ''}
          placeholder="未标"
          className={isOv ? 'overridden' : ''}
          onChange={e => onOverride(dimId, field, e.target.value)}
        />
        {isOv && <div className="base">图注: {base ?? '未标'}</div>}
      </td>
    );
  };
  return (
    <section>
      <h2>图上尺寸（在当前方案中修改即为试算，改动即时反映到所有链）</h2>
      <table>
        <thead>
          <tr>
            <th>尺寸</th><th>标注方向</th><th>单位</th><th>名义值</th><th>上偏差</th><th>下偏差</th><th>状态</th><th></th>
          </tr>
        </thead>
        <tbody>
          {drawing.dims.map(d => {
            const r = resolveDim(d, overrides[d.id]);
            const ov = overrides[d.id];
            return (
              <tr key={d.id} id={`dim-row-${d.id}`} className={flashDim === d.id ? 'flash' : ''}>
                <td>{d.label}</td>
                <td>{featLabel(drawing, d.from)} → {featLabel(drawing, d.to)}</td>
                <td>{d.unit}</td>
                {cell(d.id, 'nominal', d.nominal)}
                {cell(d.id, 'tolPlus', d.tolPlus)}
                {cell(d.id, 'tolMinus', d.tolMinus)}
                <td>
                  {r.missing.length > 0 ? (
                    <span className="badge warn">缺 {r.missing.join('、')}</span>
                  ) : (
                    <span className="badge ok">完整</span>
                  )}
                  {ov && <span className="badge mod">已改</span>}
                </td>
                <td>{ov && <button className="link" onClick={() => onReset(d.id)}>还原</button>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function ChainCard({
  drawing,
  chain,
  result,
  decimals,
}: {
  drawing: Drawing;
  chain: ChainDef;
  result: ChainResult;
  decimals: number;
}) {
  return (
    <section>
      <h2>
        尺寸链明细：{chainName(drawing, chain)} <JudgeBadge r={result} />
      </h2>
      {!result.pathFound && <p className="warn-text">这两点之间没有连通的尺寸链。</p>}
      {result.pathFound && (
        <>
          <p className="num">
            名义 {fmt(result.nominal, decimals)} · 最小 {fmt(result.min, decimals)} · 最大{' '}
            {fmt(result.max, decimals)} mm
            {(chain.specMin || chain.specMax) &&
              ` · 要求 [${chain.specMin ?? '-∞'} ~ ${chain.specMax ?? '+∞'}]`}
          </p>
          {!result.complete && (
            <p className="warn-text">缺少：{result.missingSummary.join('；')} —— 补齐后才出数，其他链不受影响。</p>
          )}
          <table>
            <thead>
              <tr><th>尺寸</th><th>使用方向</th><th>名义贡献</th><th>最小贡献</th><th>最大贡献</th><th>备注</th></tr>
            </thead>
            <tbody>
              {result.steps.map(s => (
                <tr key={s.dimId}>
                  <td>{s.label}</td>
                  <td>{s.sign === 1 ? '正向' : '反向'}</td>
                  <td className="num">{fmt(s.nominal, decimals)}</td>
                  <td className="num">{fmt(s.min, decimals)}</td>
                  <td className="num">{fmt(s.max, decimals)}</td>
                  <td>{s.missing.length > 0 && <span className="badge warn">缺 {s.missing.join('、')}</span>}</td>
                </tr>
              ))}
              <tr>
                <td className="total" colSpan={2}>合计（极值法）</td>
                <td className="total num">{fmt(result.nominal, decimals)}</td>
                <td className="total num">{fmt(result.min, decimals)}</td>
                <td className="total num">{fmt(result.max, decimals)}</td>
                <td></td>
              </tr>
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function ComparePanel({
  drawing,
  chains,
  overrides,
  decimals,
}: {
  drawing: Drawing;
  chains: ChainDef[];
  overrides: Record<string, DimOverride>;
  decimals: number;
}) {
  const [aId, setAId] = useState('');
  const [bId, setBId] = useState('');
  const ca = chains.find(c => c.id === aId) ?? chains[0];
  const cb = chains.find(c => c.id === bId) ?? chains[1];
  if (chains.length < 2) return null;
  const res = ca && cb ? compareChains(drawing, ca, cb, overrides) : null;
  return (
    <section>
      <h2>链间对比（A − B，共用尺寸按净系数合并）</h2>
      <p>
        <label>
          A
          <select value={ca?.id ?? ''} onChange={e => setAId(e.target.value)}>
            {chains.map(c => (
              <option key={c.id} value={c.id}>{chainName(drawing, c)}</option>
            ))}
          </select>
        </label>{' '}
        <label>
          B
          <select value={cb?.id ?? ''} onChange={e => setBId(e.target.value)}>
            {chains.map(c => (
              <option key={c.id} value={c.id}>{chainName(drawing, c)}</option>
            ))}
          </select>
        </label>
      </p>
      {res && (
        <>
          <p className="num">
            差值：名义 {fmt(res.nominal, decimals)} · 最小 {fmt(res.min, decimals)} · 最大{' '}
            {fmt(res.max, decimals)} mm
          </p>
          <p className="note">
            标「共用·抵消」的尺寸是同一个物理尺寸，两条链里同时出现、相互抵消，不按两个独立误差叠加。
          </p>
          <table>
            <thead>
              <tr><th>尺寸</th><th>净系数</th><th>名义贡献</th><th>最小贡献</th><th>最大贡献</th><th>来源</th></tr>
            </thead>
            <tbody>
              {res.steps.map(s => (
                <tr key={s.dimId} className={s.cancelled ? 'cancelled' : ''}>
                  <td>{s.label}</td>
                  <td className="num">{s.net > 0 ? `+${s.net}` : s.net}</td>
                  <td className="num">{s.net === 0 ? '0' : fmt(s.nominal, decimals)}</td>
                  <td className="num">{s.net === 0 ? '0' : fmt(s.min, decimals)}</td>
                  <td className="num">{s.net === 0 ? '0' : fmt(s.max, decimals)}</td>
                  <td>
                    {s.cancelled && <span className="badge shared">共用·抵消</span>}
                    {s.shared && !s.cancelled && <span className="badge shared">共用</span>}
                    {s.missing.length > 0 && <span className="badge warn">缺 {s.missing.join('、')}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function DiffPanel({
  drawing,
  chains,
  active,
  parent,
  decimals,
  onLocate,
}: {
  drawing: Drawing;
  chains: ChainDef[];
  active: Scenario;
  parent: Scenario | null;
  decimals: number;
  onLocate: (dimId: string) => void;
}) {
  const rows = useMemo(() => {
    if (!parent) return [];
    const sig = (r: ChainResult) =>
      r.complete
        ? `c|${r.nominal}|${r.min}|${r.max}|${r.judgment ?? ''}`
        : `i|${r.missingSummary.join(',')}`;
    return chains
      .map(c => {
        const ra = computeChain(drawing, c, active.overrides);
        const rb = computeChain(drawing, c, parent.overrides);
        const path = findPath(drawing, c.from, c.to) ?? [];
        const dimIds = [...new Set(path.map(p => p.dimId))].filter(
          id =>
            JSON.stringify(active.overrides[id] ?? null) !==
            JSON.stringify(parent.overrides[id] ?? null),
        );
        return { chain: c, ra, rb, changed: sig(ra) !== sig(rb), dimIds };
      })
      .filter(r => r.changed);
  }, [drawing, chains, active, parent]);

  const range = (r: ChainResult) =>
    r.complete
      ? `${fmt(r.nominal, decimals)} [${fmt(r.min, decimals)} ~ ${fmt(r.max, decimals)}]`
      : `缺值（${r.missingSummary.join('；')}）`;

  return (
    <section>
      <h2>方案差异{parent ? `（「${parent.name}」→「${active.name}」）` : ''}</h2>
      {!parent && (
        <p className="note">当前是原始方案。点上方「复制当前方案做对比」后修改尺寸，这里会列出前后差异；切回原方案可单独核对。</p>
      )}
      {parent && rows.length === 0 && <p className="note">与「{parent.name}」相比没有影响结果的改动。</p>}
      {parent &&
        rows.map(r => (
          <div key={r.chain.id} className="diff-row">
            <strong>{chainName(drawing, r.chain)}</strong>{' '}
            <span className="num">{range(r.rb)}</span> → <span className="num">{range(r.ra)}</span>{' '}
            <JudgeBadge r={r.ra} />
            {r.dimIds.length > 0 && (
              <span>
                影响来源：
                {r.dimIds.map(id => (
                  <button key={id} className="chip" onClick={() => onLocate(id)}>
                    {drawing.dims.find(d => d.id === id)?.label ?? id}
                  </button>
                ))}
              </span>
            )}
          </div>
        ))}
    </section>
  );
}
