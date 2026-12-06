import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Stage from './components/Stage';
import Panel from './components/Panel';
import {
  GEARS,
  SAMPLES,
  buildOutputSvg,
  downloadSvg,
  measureSamplePair,
  solveConfig,
  fmt,
  uid,
  type BoundaryMark,
  type Branch,
  type CustomPair,
  type Draft,
  type GearId,
  type Pt,
  type Stroke,
} from './pantograph/model';
import { DEFAULT_LAYERS, type LayerState, type LogEntry, type ViewMode } from './pantograph/ui-types';

const INITIAL_T: Pt = { x: SAMPLES[0].p.x, y: SAMPLES[0].p.y }; // 底图起点 A

export default function App() {
  const [gearId, setGearId] = useState<GearId>('zoom2');
  const gear = GEARS[gearId];

  const [branch, setBranch] = useState<Branch>(1);
  const [penDown, setPenDown] = useState(true); // 打开页面即可直接拖动描线
  const [tracerRaw, setTracerRaw] = useState<Pt>(INITIAL_T);
  const [dragging, setDragging] = useState(false);

  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const activeStrokeId = useRef<string | null>(null);
  const strokesRef = useRef<Stroke[]>([]);
  strokesRef.current = strokes;
  /** 一次越界拖动过程：记录鼠标想去的最远位置与当时实际够到的位置 */
  const excursionRef = useRef<{ farthest: Pt; actual: Pt } | null>(null);

  const [oldDraft, setOldDraft] = useState<Draft | null>(null);
  const [view, setView] = useState<ViewMode>('table');
  const [layers, setLayers] = useState<LayerState>(DEFAULT_LAYERS);
  const [outputTarget, setOutputTarget] = useState<'current' | 'old'>('current');

  const [selectedSampleIds, setSelectedSampleIds] = useState<string[]>([]);
  const [customPairs, setCustomPairs] = useState<CustomPair[]>([]);
  const [boundaryMarks, setBoundaryMarks] = useState<BoundaryMark[]>([]);
  const [shiftPrevId, setShiftPrevId] = useState<GearId | null>(null);

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [exportInfo, setExportInfo] = useState<{ segments: number; widthMm: number; heightMm: number } | null>(null);

  const config = useMemo(() => solveConfig(gear, tracerRaw, branch), [gear, tracerRaw, branch]);

  const addLog = useCallback((text: string, tone: LogEntry['tone'] = 'info') => {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    setLogs((prev) => [{ id: uid('log'), time, text, tone }, ...prev].slice(0, 14));
  }, []);

  useEffect(() => {
    addLog('页面就绪：默认 2.00× 放大二档。按住台面拖动临摹笔 T 即可沿底图描线。', 'ok');
  }, [addLog]);

  /* ---------------- 档位 / 姿态 / 笔 ---------------- */

  const handleSelectGear = (id: GearId) => {
    if (id === gearId) return;
    const prev = gearId;
    setShiftPrevId(prev);
    setGearId(id);
    setPenDown(false); // 换档必须抬笔，避免跨档混线
    setDragging(false);
    activeStrokeId.current = null;
    addLog(
      `换档 ${GEARS[prev].label} → ${GEARS[id].label}（${GEARS[id].ratioText}，k=${GEARS[id].k}）：换挡接点 C 移至 ${GEARS[id].hole}，四根杆按本档长度重画，已自动抬笔。`,
      'ok',
    );
  };

  const handleTogglePen = () => {
    const next = !penDown;
    setPenDown(next);
    if (!next) activeStrokeId.current = null;
    addLog(next ? '落笔：之后的拖动将记录为新的一段线。' : '抬笔：移动只带动机构、不描线；现在可以切换杆姿态。', next ? 'ok' : 'info');
  };

  const handleSwitchBranch = () => {
    if (penDown) {
      addLog('落笔状态下不能切换杆姿态，请先点「抬笔」。', 'warn');
      return;
    }
    setBranch((b) => (b === 1 ? -1 : 1));
    addLog(`切换到${branch === 1 ? '姿态 ②（另一侧面）' : '姿态 ①（原侧面）'}：同一笔位的接点与出图笔已整体换到镜像姿态。`, 'info');
  };

  const handleToggleLayer = (key: keyof LayerState) => {
    setLayers((l) => ({ ...l, [key]: !l[key] }));
  };

  /* ---------------- 采样 / 测量 ---------------- */

  const handleSampleClick = (id: string) => {
    setSelectedSampleIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [id];
      return [...prev, id];
    });
    const s = SAMPLES.find((x) => x.id === id);
    addLog(`点选采样点 ${id}（${s?.label ?? id}）：对应出图点 = (${fmt((s?.p.x ?? 0) * gear.k)}, ${fmt((s?.p.y ?? 0) * gear.k)}) mm。`);
  };

  const handlePickSamples = (ids: [string, string]) => {
    setSelectedSampleIds([ids[0], ids[1]]);
    setLayers((l) => ({ ...l, measure: true }));
  };

  const handleSaveCurrentPair = () => {
    if (selectedSampleIds.length !== 2) return;
    const [aId, bId] = selectedSampleIds;
    const exists = customPairs.some(
      (cp) => (cp.aId === aId && cp.bId === bId) || (cp.aId === bId && cp.bId === aId),
    );
    if (exists) {
      addLog('这组测量已经保存过。');
      return;
    }
    const m = measureSamplePair(aId, bId, gear.k);
    setCustomPairs((prev) => [...prev, { id: uid('pair'), aId, bId }]);
    addLog(`保存测量组 ${aId}↔${bId}：输入 ${fmt(m.dIn, 1)} mm，输出 ${fmt(m.dOut, 1)} mm，比例 ${m.ratio.toFixed(2)}。`, 'ok');
  };

  const handleRemoveCustomPair = (id: string) => {
    setCustomPairs((prev) => prev.filter((cp) => cp.id !== id));
  };

  /* ---------------- 拖动描线 ---------------- */

  const handleDragStart = (world: Pt) => {
    setDragging(true);
    setTracerRaw(world);
    if (penDown) {
      const cfg = solveConfig(gear, world, branch);
      const stroke: Stroke = { id: uid('stroke'), gearId: gear.id, k: gear.k, points: [{ t: cfg.T, q: cfg.Q }] };
      setStrokes((prev) => [...prev, stroke]);
      activeStrokeId.current = stroke.id;
    } else {
      activeStrokeId.current = null;
    }
  };

  const handleDragMove = (world: Pt) => {
    setTracerRaw(world);
    const cfg = solveConfig(gear, world, branch);

    // 越界过程中只跟踪“鼠标想去的最远点”；回到可达处或松手时留下一组标记
    if (cfg.clamped) {
      const ex = excursionRef.current ?? { farthest: world, actual: cfg.T };
      if (Math.hypot(world.x, world.y) >= Math.hypot(ex.farthest.x, ex.farthest.y)) {
        ex.farthest = world;
        ex.actual = cfg.T;
      }
      excursionRef.current = ex;
    } else if (excursionRef.current) {
      const ex = excursionRef.current;
      setBoundaryMarks((prev) => [...prev.slice(-11), { id: uid('bm'), desired: ex.farthest, actual: ex.actual }]);
      excursionRef.current = null;
    }

    const sid = activeStrokeId.current;
    if (penDown && sid) {
      setStrokes((prev) =>
        prev.map((s) => {
          if (s.id !== sid) return s;
          const lastPt = s.points[s.points.length - 1];
          if (lastPt && Math.hypot(cfg.T.x - lastPt.t.x, cfg.T.y - lastPt.t.y) < 1.4) return s;
          return { ...s, points: [...s.points, { t: cfg.T, q: cfg.Q }] };
        }),
      );
    }
  };

  const handleDragEnd = () => {
    setDragging(false);
    if (excursionRef.current) {
      const ex = excursionRef.current;
      setBoundaryMarks((prev) => [...prev.slice(-11), { id: uid('bm'), desired: ex.farthest, actual: ex.actual }]);
      excursionRef.current = null;
    }
    const sid = activeStrokeId.current;
    if (sid) {
      const s = strokesRef.current.find((x) => x.id === sid);
      if (s) addLog(`结束一段落笔线：${s.points.length} 个采样点（${GEARS[s.gearId].ratioText} 档）。`);
    }
    activeStrokeId.current = null;
  };

  /* ---------------- 草稿 / 旧稿 ---------------- */

  const handleArchive = () => {
    if (strokes.length === 0) {
      addLog('当前稿还没有笔迹，无法存档。', 'warn');
      return;
    }
    const snapshot: Stroke[] = strokes.map((s) => ({
      ...s,
      points: s.points.map((p) => ({ t: { ...p.t }, q: { ...p.q } })),
    }));
    const draft: Draft = {
      id: uid('draft'),
      name: `旧稿 · ${GEARS[gearId].label}`,
      gearId,
      k: gear.k,
      createdAt: Date.now(),
      strokes: snapshot,
    };
    setOldDraft(draft);
    setStrokes([]);
    activeStrokeId.current = null;
    setExportInfo(null);
    setView('table');
    addLog(
      `旧稿已存档冻结：${snapshot.length} 段、${snapshot.reduce((n, s) => n + s.points.length, 0)} 点（k=${gear.k}）。现在切换到另一档再描第二份，紫色为旧稿对照。`,
      'ok',
    );
  };

  const handleUndo = () => {
    if (strokes.length === 0) return;
    const last = strokes[strokes.length - 1];
    setStrokes(strokes.slice(0, -1));
    addLog(`撤销末段（${last.points.length} 点）。`);
  };

  const handleClearCurrent = () => {
    if (strokes.length === 0) return;
    setStrokes([]);
    activeStrokeId.current = null;
    addLog('已清空当前稿（旧稿与边界标记保留）。', 'warn');
  };

  const handleClearMarks = () => {
    setBoundaryMarks([]);
    excursionRef.current = null;
    addLog('已清除越界留下的目标/实际标记。');
  };

  /* ---------------- 导出 ---------------- */

  const handleExport = () => {
    const isCurrent = outputTarget === 'current';
    const src = isCurrent
      ? { name: `新稿-${gear.label}`, gearId, k: gear.k, ratioText: gear.ratioText, strokes, color: '#dc2626' }
      : oldDraft
        ? { name: oldDraft.name, gearId: oldDraft.gearId, k: oldDraft.k, ratioText: GEARS[oldDraft.gearId].ratioText, strokes: oldDraft.strokes, color: '#7c3aed' }
        : null;
    if (!src || src.strokes.length === 0) {
      addLog('导出对象还没有出图笔迹，先描一段或切换导出对象。', 'warn');
      return;
    }
    try {
      const svg = buildOutputSvg(src);
      const sizeMatch = svg.match(/width="([\d.]+)mm"\s+height="([\d.]+)mm"/);
      if (sizeMatch) setExportInfo({ segments: src.strokes.length, widthMm: Number(sizeMatch[1]), heightMm: Number(sizeMatch[2]) });
      const fname = `pantograph-output-${outputTarget}-k${src.k}-${Date.now().toString(36)}.svg`;
      downloadSvg(svg, fname);
      addLog(`已导出独立 SVG：${src.strokes.length} 个线段路径，坐标与画面一致，毫米尺寸可量。`, 'ok');
    } catch (err) {
      addLog(`导出失败：${err instanceof Error ? err.message : String(err)}`, 'warn');
    }
  };

  const currentPointCount = useMemo(() => strokes.reduce((n, s) => n + s.points.length, 0), [strokes]);

  return (
    <div className="app">
      <header className="app-header">
        <div className="header-text">
          <h1>
            四杆缩放描图架
            <span className="title-sub">React + TypeScript · 平面机构示意</span>
          </h1>
          <p className="subtitle">
            推着临摹笔 T 沿底图走，平行四边形四杆带动出图笔 Q 描出缩放副本 · 台面坐标单位 mm，O 为固定点
          </p>
        </div>
        <div className="flow-steps" aria-label="操作流程">
          {['选档位', '拖 T 描线', '采样核对测距', '存档旧稿', '换档描第二份', '导出 SVG'].map((s, i) => (
            <span key={s} className="step"><i>{i + 1}</i>{s}</span>
          ))}
        </div>
      </header>

      <main className="layout">
        <section className="stage-card">
          <div className="stage-toolbar">
            <span className="badge" style={{ borderColor: gear.accent, color: gear.accent, background: gear.soft }}>
              {gear.label} {gear.ratioText} · k={gear.k.toFixed(2)}
            </span>
            <span className="readout">T = ({fmt(config.T.x)}, {fmt(config.T.y)}) mm</span>
            <span className="readout">Q = ({fmt(config.Q.x)}, {fmt(config.Q.y)}) mm</span>
            <span className={`readout ${config.clamped ? 'readout-warn' : 'readout-ok'}`}>
              {config.clamped ? '⚠ 到达可达边界，实际笔位已夹取' : '● 位于可达域内'}
            </span>
            <span className="readout">{penDown ? '🔴 落笔' : '⚪ 抬笔'} · {branch === 1 ? '姿态①' : '姿态②'}</span>
            {oldDraft && <span className="badge badge-old">旧稿对照中 · {GEARS[oldDraft.gearId].ratioText}</span>}
          </div>
          <Stage
            view={view}
            gearId={gearId}
            config={config}
            branch={branch}
            penDown={penDown}
            dragging={dragging}
            layers={layers}
            currentStrokes={strokes}
            oldDraft={oldDraft}
            outputTarget={outputTarget}
            selectedSampleIds={selectedSampleIds}
            boundaryMarks={boundaryMarks}
            shiftPrevId={shiftPrevId}
            onSampleClick={handleSampleClick}
            onDragStart={handleDragStart}
            onDragMove={handleDragMove}
            onDragEnd={handleDragEnd}
          />
        </section>

        <Panel
          gearId={gearId}
          branch={branch}
          penDown={penDown}
          view={view}
          layers={layers}
          currentStrokeCount={strokes.length}
          currentPointCount={currentPointCount}
          oldDraft={oldDraft}
          outputTarget={outputTarget}
          selectedSampleIds={selectedSampleIds}
          customPairs={customPairs}
          boundaryMarkCount={boundaryMarks.length}
          shiftPrevId={shiftPrevId}
          logs={logs}
          canUndo={strokes.length > 0}
          onSelectGear={handleSelectGear}
          onTogglePen={handleTogglePen}
          onSwitchBranch={handleSwitchBranch}
          onSetView={setView}
          onToggleLayer={handleToggleLayer}
          onArchive={handleArchive}
          onUndo={handleUndo}
          onClearCurrent={handleClearCurrent}
          onClearMarks={handleClearMarks}
          onDismissShift={() => setShiftPrevId(null)}
          onSelectOutputTarget={setOutputTarget}
          onPickSamples={handlePickSamples}
          onSaveCurrentPair={handleSaveCurrentPair}
          onRemoveCustomPair={handleRemoveCustomPair}
          onExport={handleExport}
          exportInfo={exportInfo}
        />
      </main>
    </div>
  );
}
