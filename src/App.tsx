import { useEffect, useMemo, useState } from 'react';
import './App.css';
import {
  BOARD, CORNERS, CORNER_LABEL, DEFAULT_PLACEMENT, FIXTURE, TABLE,
  type CornerId, type Placement,
} from './model';
import { EPS, comparePlacements, evalMeasure, evalPlacement } from './geometry';
import { TableView } from './components/TableView';
import { BoardView } from './components/BoardView';

const LS_KEY = 'hole-checker-v1';

interface Persisted {
  current: Placement;
  slotA: Placement | null;
  slotB: Placement | null;
  tol: number;
}

function loadPersisted(): Persisted {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return { current: DEFAULT_PLACEMENT, slotA: null, slotB: null, tol: 2, ...JSON.parse(raw) };
  } catch { /* 忽略损坏的存档 */ }
  return { current: DEFAULT_PLACEMENT, slotA: null, slotB: null, tol: 2 };
}

const fmt = (n: number) => n.toFixed(1);
const fmtVec = (v: { x: number; y: number }) => `(${fmt(v.x)}, ${fmt(v.y)})`;

function placementLabel(pl: Placement) {
  return `旋转${pl.rotation * 90}° · 基准角:板${CORNER_LABEL[pl.datum]} · 定位角:台面${CORNER_LABEL[pl.anchor]} · 偏移(${fmt(pl.offsetX)}, ${fmt(pl.offsetY)})`;
}

export default function App() {
  const [persisted] = useState(loadPersisted);
  const [placement, setPlacement] = useState<Placement>(persisted.current);
  const [slotA, setSlotA] = useState<Placement | null>(persisted.slotA);
  const [slotB, setSlotB] = useState<Placement | null>(persisted.slotB);
  const [selectedHole, setSelectedHole] = useState<string | null>(null);
  const [mx, setMx] = useState('');
  const [my, setMy] = useState('');
  const [tol, setTol] = useState(persisted.tol);
  const [copied, setCopied] = useState(false);

  // 重开页面可恢复:当前摆法、两套已存摆法、容差都持久化
  useEffect(() => {
    const data: Persisted = { current: placement, slotA, slotB, tol };
    localStorage.setItem(LS_KEY, JSON.stringify(data));
  }, [placement, slotA, slotB, tol]);

  const ev = useMemo(() => evalPlacement(placement, BOARD, TABLE, FIXTURE), [placement]);
  const evalA = useMemo(() => (slotA ? evalPlacement(slotA, BOARD, TABLE, FIXTURE) : null), [slotA]);
  const evalB = useMemo(() => (slotB ? evalPlacement(slotB, BOARD, TABLE, FIXTURE) : null), [slotB]);
  const cmp = useMemo(
    () => (slotA && slotB ? comparePlacements(slotA, slotB, BOARD, TABLE, FIXTURE) : null),
    [slotA, slotB],
  );

  const measure = useMemo(() => {
    const x = parseFloat(mx);
    const y = parseFloat(my);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !(tol >= 0)) return null;
    return evalMeasure({ x, y }, tol, placement, BOARD, TABLE);
  }, [mx, my, tol, placement]);

  const selected = selectedHole ? ev.holes.find((h) => h.hole.id === selectedHole) ?? null : null;

  const rotate = (dir: 1 | -1) =>
    setPlacement((p) => ({ ...p, rotation: (((p.rotation + dir) % 4) + 4) % 4 as Placement['rotation'] }));

  const usable = ev.holes.filter((h) => ev.operable(h));
  const excluded = ev.holes.filter((h) => !ev.operable(h));

  const exclusionReason = (h: (typeof ev.holes)[number]) => {
    const reasons: string[] = [];
    if (!ev.fits) {
      if (ev.outOfTable) reasons.push('板超出台面');
      if (ev.stopHits.length) reasons.push(`板边侵入${ev.stopHits.join('、')}`);
    }
    if (h.underClamps.length) reasons.push(`孔心位于${h.underClamps.join('、')}之下`);
    return reasons.join(';');
  };

  const copyChecklist = async () => {
    const lines: string[] = [
      `孔位核对清单 — ${BOARD.name}`,
      `摆法: ${placementLabel(placement)}`,
      `台面坐标系: 原点=台面左下角, X向右, Y向上; 板件坐标系: 原点=基准角(板${CORNER_LABEL[placement.datum]}), 沿板边向板内量取`,
      `判定: ${ev.fits ? '板排得下' : `板排不下(${exclusionReason(ev.holes[0])})`}`,
      `可用孔(${usable.length}):`,
      ...usable.map((h) => `  ${h.hole.id}  板件${fmtVec(h.local)}  台面${fmtVec(h.table)}  ⌀${h.hole.dia}`),
      `排除孔(${excluded.length}):`,
      ...excluded.map((h) => `  ${h.hole.id}  板件${fmtVec(h.local)}  台面${fmtVec(h.table)}  原因: ${exclusionReason(h)}`),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* 剪贴板不可用时静默 */ }
  };

  return (
    <div className="app">
      <header>
        <h1>顶面找孔核对台</h1>
        <p className="sub">
          {BOARD.name} {BOARD.width}×{BOARD.height}mm · 台面 {TABLE.width}×{TABLE.height}mm ·
          全部数据为教学虚构 · 判定间隙阈值 {EPS}mm
        </p>
      </header>

      <section className="rules">
        <strong>页面统一判定规则:</strong>
        ① 台面坐标系固定:原点=台面左下角,X 向右,Y 向上;板件坐标系:原点=板上的基准角,沿两条板边向板内量取 (u, v)。
        ② 板只允许平移和 90° 整数倍旋转,基准角可放到台面四个角之一定位。
        ③ 边/孔心与障碍<b>刚好相接(间隙为 0)不算侵入</b>;只有实际进入(重叠 &gt; {EPS}mm)才算:
        板边侵入挡块 → 板排不下;孔心进入压条 → 板可放下但该孔不可操作。
      </section>

      <section className="controls">
        <div className="ctl">
          <label>基准角(板上记孔位的角)</label>
          <select value={placement.datum} onChange={(e) => setPlacement({ ...placement, datum: e.target.value as CornerId })}>
            {CORNERS.map((c) => <option key={c} value={c}>板{CORNER_LABEL[c]}</option>)}
          </select>
        </div>
        <div className="ctl">
          <label>定位角(基准角放到台面哪个角)</label>
          <select value={placement.anchor} onChange={(e) => setPlacement({ ...placement, anchor: e.target.value as CornerId })}>
            {CORNERS.map((c) => <option key={c} value={c}>台面{CORNER_LABEL[c]}</option>)}
          </select>
        </div>
        <div className="ctl">
          <label>旋转(90° 整数倍)</label>
          <div className="row">
            <button onClick={() => rotate(-1)}>⟲ 90°</button>
            <span className="rot">{placement.rotation * 90}°</span>
            <button onClick={() => rotate(1)}>⟳ 90°</button>
          </div>
        </div>
        <div className="ctl">
          <label>偏移 X(mm,自定位角向台面内)</label>
          <input type="number" value={placement.offsetX}
            onChange={(e) => setPlacement({ ...placement, offsetX: parseFloat(e.target.value) || 0 })} />
        </div>
        <div className="ctl">
          <label>偏移 Y(mm)</label>
          <input type="number" value={placement.offsetY}
            onChange={(e) => setPlacement({ ...placement, offsetY: parseFloat(e.target.value) || 0 })} />
        </div>
        <div className={`fit-banner ${ev.fits ? 'ok' : 'bad'}`}>
          {ev.fits
            ? '✓ 板排得下(未出界、未侵入挡块)'
            : `✗ 板排不下:${[ev.outOfTable ? '板超出台面' : '', ev.stopHits.length ? `板边侵入${ev.stopHits.join('、')}` : ''].filter(Boolean).join(';')}`}
        </div>
      </section>

      <section className="views">
        <figure>
          <figcaption>台面俯视图(台面坐标系:原点 O=台面左下角)</figcaption>
          <TableView table={TABLE} fixture={FIXTURE} board={BOARD} placement={placement}
            evalRes={ev} selectedHole={selectedHole} onSelectHole={setSelectedHole}
            measurePoint={measure ? measure.table : null} />
        </figure>
        <figure>
          <figcaption>板件局部图(板件坐标系:原点=基准角·板{CORNER_LABEL[placement.datum]},沿板边向板内)</figcaption>
          <BoardView board={BOARD} placement={placement} selectedHole={selectedHole}
            onSelectHole={setSelectedHole}
            measureCanonical={measure ? measure.canonical : null} />
        </figure>
      </section>

      {selected && (
        <section className="readout">
          <strong>孔 {selected.hole.id}(⌀{selected.hole.dia})读数:</strong>
          <span>板件坐标系(基准角·板{CORNER_LABEL[placement.datum]}): <b>{fmtVec(selected.local)}</b></span>
          <span>台面坐标系(原点·台面左下角): <b>{fmtVec(selected.table)}</b></span>
          <span className={ev.operable(selected) ? 'ok-text' : 'bad-text'}>
            {ev.operable(selected) ? '状态: 可操作' : `状态: 不可操作(${exclusionReason(selected)})`}
          </span>
        </section>
      )}

      <section className="panel">
        <h2>测量点核对(输入台面坐标)</h2>
        <div className="row">
          <label>台面 X <input type="number" value={mx} onChange={(e) => setMx(e.target.value)} placeholder="mm" /></label>
          <label>台面 Y <input type="number" value={my} onChange={(e) => setMy(e.target.value)} placeholder="mm" /></label>
          <label>测量容差 <input type="number" value={tol} min={0} step={0.1}
            onChange={(e) => setTol(parseFloat(e.target.value) || 0)} /> mm</label>
        </div>
        {measure && (
          <div className="measure-result">
            <div>
              对应板件坐标系(基准角·板{CORNER_LABEL[placement.datum]}): <b>{fmtVec(measure.local)}</b>
              {' '}(板件固有坐标 {fmtVec(measure.canonical)})
            </div>
            <div className={`verdict v-${measure.verdict.kind}`}>
              {measure.verdict.kind === 'exact' && `✓ 正好落在孔 ${measure.verdict.holeIds.join('、')} 上`}
              {measure.verdict.kind === 'within' && `≈ 在容差 ${tol}mm 内命中孔 ${measure.verdict.holeIds.join('、')}${measure.verdict.holeIds.length > 1 ? '(同时落在多个孔的容差内,全部列出)' : ''}`}
              {measure.verdict.kind === 'inside-no-match' && '○ 在板内,但容差内对不上任何孔'}
              {measure.verdict.kind === 'outside' && '✗ 在板外'}
            </div>
            <div className="dists">
              各孔距离: {measure.distances.map((d) => `${d.id}=${fmt(d.d)}mm`).join('  ')}
            </div>
          </div>
        )}
      </section>

      <section className="panel">
        <h2>摆法存档与比较(转向前后两套)</h2>
        <div className="slots">
          {([['A', slotA, setSlotA, evalA], ['B', slotB, setSlotB, evalB]] as const).map(([key, slot, setSlot, slotEval]) => (
            <div className="slot" key={key}>
              <h3>摆法{key === 'A' ? '一' : '二'}</h3>
              {slot ? (
                <>
                  <div className="slot-desc">{placementLabel(slot)}</div>
                  <div className="slot-desc">{slotEval!.fits ? '板排得下' : '板排不下'} · 可操作孔 {slotEval!.holes.filter((h) => slotEval!.operable(h)).length}/{BOARD.holes.length}</div>
                  <div className="row">
                    <button onClick={() => setPlacement({ ...slot })}>恢复此摆法(含基准角)</button>
                    <button onClick={() => setSlot(null)}>清除</button>
                  </div>
                </>
              ) : <div className="slot-desc empty">(空)</div>}
              <button className="primary" onClick={() => setSlot({ ...placement })}>保存当前摆法到此</button>
            </div>
          ))}
        </div>
        {cmp && evalA && evalB && (
          <table className="cmp">
            <thead>
              <tr><th>孔</th><th>摆法一·台面坐标</th><th>摆法二·台面坐标</th><th>位移</th><th>台面位置变化</th><th>可操作状态</th></tr>
            </thead>
            <tbody>
              {cmp.map((c) => (
                <tr key={c.id} className={c.moved || c.operableChanged ? 'changed' : ''}>
                  <td>{c.id}</td>
                  <td>{fmtVec(c.tableA)}</td>
                  <td>{fmtVec(c.tableB)}</td>
                  <td>{fmt(c.dist)}mm</td>
                  <td>{c.moved ? '变了' : '不变'}</td>
                  <td>
                    {c.operableA ? '可' : '否'} → {c.operableB ? '可' : '否'}
                    {c.operableChanged ? '(变了)' : '(不变)'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="panel">
        <h2>本次摆法·孔位核对清单</h2>
        <div className="row">
          <span className="muted">只有排得下且能操作的孔进入可用部分;重开页面后按同一摆法可复核。</span>
          <button className="primary" onClick={copyChecklist}>{copied ? '已复制 ✓' : '复制清单'}</button>
        </div>
        <table className="cmp">
          <thead>
            <tr><th>孔</th><th>⌀</th><th>板件坐标(基准角系)</th><th>台面坐标</th><th>结论</th></tr>
          </thead>
          <tbody>
            {usable.map((h) => (
              <tr key={h.hole.id} className="ok-row">
                <td>{h.hole.id}</td><td>{h.hole.dia}</td>
                <td>{fmtVec(h.local)}</td><td>{fmtVec(h.table)}</td>
                <td>可用</td>
              </tr>
            ))}
            {excluded.map((h) => (
              <tr key={h.hole.id} className="bad-row">
                <td>{h.hole.id}</td><td>{h.hole.dia}</td>
                <td>{fmtVec(h.local)}</td><td>{fmtVec(h.table)}</td>
                <td>排除:{exclusionReason(h)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
