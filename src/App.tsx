import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { compileSource } from './braille/compile';
import { cellAtOffset, cellsForRange, layoutDocument } from './braille/layout';
import { computeDiff } from './braille/diff';
import { DEFAULT_NARROW, DEFAULT_WIDE, SAMPLES, type Sample } from './braille/samples';
import type { EdgeHit, MoveSegment, PlacedCell, Spec, UnsupportedMark } from './braille/types';
import { SourceEditor, type TextSelection } from './components/SourceEditor';
import { SpecControls, type SpecKey } from './components/SpecControls';
import { DiffPanel } from './components/DiffPanel';
import { ProofView } from './components/ProofView';
import { InspectorBar } from './components/InspectorBar';
import { SelectionBar } from './components/SelectionBar';
import { CodeTableModal } from './components/CodeTableModal';
import { UnsupportedPanel } from './components/UnsupportedPanel';

export default function App() {
  const [source, setSource] = useState<string>(SAMPLES[0].text);
  const [sampleId, setSampleId] = useState<string | null>(SAMPLES[0].id);
  const [wideSpec, setWideSpec] = useState<Spec>({ ...DEFAULT_WIDE });
  const [narrowSpec, setNarrowSpec] = useState<Spec>({ ...DEFAULT_NARROW });
  const [activeKey, setActiveKey] = useState<SpecKey>('wide');
  const [sel, setSel] = useState<TextSelection>({ start: 0, end: 0 });
  const [inspectCellId, setInspectCellId] = useState<string | null>(null);
  const [flashCellId, setFlashCellId] = useState<string | null>(null);
  const [matchCursor, setMatchCursor] = useState(0);
  const [showMoveMarks, setShowMoveMarks] = useState(true);
  const [codeTableOpen, setCodeTableOpen] = useState(false);
  const [pendingReveal, setPendingReveal] = useState<{ key: SpecKey; cellId: string } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const flashTimer = useRef<number | null>(null);

  // ---- 派生数据：原文变化时两版结果同时更新 ----
  const doc = useMemo(() => compileSource(source), [source]);
  const wideLayout = useMemo(() => layoutDocument(doc, wideSpec), [doc, wideSpec]);
  const narrowLayout = useMemo(() => layoutDocument(doc, narrowSpec), [doc, narrowSpec]);
  const diff = useMemo(() => computeDiff(doc, wideLayout, narrowLayout), [doc, wideLayout, narrowLayout]);

  const activeLayout = activeKey === 'wide' ? wideLayout : narrowLayout;
  const specLabel = activeKey === 'wide' ? '宽版' : '窄版';
  const activeSample: Sample | undefined = SAMPLES.find((s) => s.id === sampleId);

  // ---- 选区 -> 当前版本对应点格 ----
  const matches = useMemo<PlacedCell[]>(() => {
    if (sel.start === sel.end) {
      const p = cellAtOffset(activeLayout, sel.start);
      return p ? [p] : [];
    }
    return cellsForRange(activeLayout, sel.start, sel.end);
  }, [sel, activeLayout]);

  const matchIds = useMemo(() => new Set(matches.map((m) => m.cell.id)), [matches]);
  const cursor = Math.min(matchCursor, Math.max(0, matches.length - 1));
  const inspectedPlaced = inspectCellId ? activeLayout.placements.get(inspectCellId) ?? null : null;
  const snippet = source.slice(sel.start, sel.end);

  const activeEdgeHits = activeKey === 'wide' ? wideLayout.edgeHits : narrowLayout.edgeHits;

  // ---- 滚动 / 闪烁 ----
  const revealCell = useCallback((cellId: string, flash = true) => {
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-cell-id="${cellId}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      if (flash) {
        setFlashCellId(cellId);
        if (flashTimer.current) window.clearTimeout(flashTimer.current);
        flashTimer.current = window.setTimeout(() => {
          setFlashCellId((cur) => (cur === cellId ? null : cur));
        }, 1500);
      }
    });
  }, []);

  // 跨规格切换后，等新布局渲染完再定位
  useEffect(() => {
    if (pendingReveal && activeKey === pendingReveal.key) {
      revealCell(pendingReveal.cellId);
      setPendingReveal(null);
    }
  }, [pendingReveal, activeKey, activeLayout, revealCell]);

  // ---- 事件处理 ----
  const handleSelectionChange = useCallback((s: TextSelection) => {
    setSel(s);
    setMatchCursor(0);
  }, []);

  const handleSourceChange = useCallback((v: string) => {
    setSource(v);
    setSampleId(null);
  }, []);

  const applySourceSelection = useCallback((start: number, end: number, focus = false) => {
    setSel({ start, end });
    setMatchCursor(0);
    const ta = textareaRef.current;
    if (ta) {
      if (focus) ta.focus();
      ta.setSelectionRange(start, end);
    }
  }, []);

  const handleCellClick = useCallback(
    (p: PlacedCell) => {
      setInspectCellId(p.cell.id);
      applySourceSelection(p.cell.sourceStart, p.cell.sourceEnd, false);
      setFlashCellId(p.cell.id);
      if (flashTimer.current) window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => {
        setFlashCellId((cur) => (cur === p.cell.id ? null : cur));
      }, 1500);
    },
    [applySourceSelection],
  );

  const handleSegmentSelect = useCallback(
    (seg: MoveSegment) => {
      setInspectCellId(null);
      applySourceSelection(seg.start, seg.end, false);
      const first = cellsForRange(activeLayout, seg.start, seg.end)[0];
      if (first) revealCell(first.cell.id);
    },
    [activeLayout, applySourceSelection, revealCell],
  );

  const handleLocateInSpec = useCallback(
    (seg: MoveSegment, key: SpecKey) => {
      setInspectCellId(null);
      applySourceSelection(seg.start, seg.end, false);
      const layout = key === 'wide' ? wideLayout : narrowLayout;
      const first = cellsForRange(layout, seg.start, seg.end)[0];
      if (!first) return;
      if (key === activeKey) {
        revealCell(first.cell.id);
      } else {
        setActiveKey(key);
        setPendingReveal({ key, cellId: first.cell.id });
      }
    },
    [activeKey, applySourceSelection, revealCell, wideLayout, narrowLayout],
  );

  const handleEdgeSelect = useCallback(
    (h: EdgeHit) => {
      setInspectCellId(null);
      applySourceSelection(h.runStart, h.runEnd, false);
      const first = cellsForRange(activeLayout, h.runStart, h.runEnd)[0];
      if (first) revealCell(first.cell.id);
    },
    [activeLayout, applySourceSelection, revealCell],
  );

  const handleUnsupportedLocate = useCallback(
    (m: UnsupportedMark) => {
      applySourceSelection(m.offset, m.end, true);
    },
    [applySourceSelection],
  );

  const handleLocateCellSource = useCallback(
    (p: PlacedCell) => {
      applySourceSelection(p.cell.sourceStart, p.cell.sourceEnd, true);
    },
    [applySourceSelection],
  );

  const gotoMatch = useCallback(
    (dir: 1 | -1) => {
      if (matches.length === 0) return;
      const next = (cursor + dir + matches.length) % matches.length;
      setMatchCursor(next);
      revealCell(matches[next].cell.id);
    },
    [matches, cursor, revealCell],
  );

  const loadSample = useCallback((s: Sample) => {
    setSource(s.text);
    setSampleId(s.id);
    setInspectCellId(null);
    setSel({ start: 0, end: 0 });
    setMatchCursor(0);
    if (s.recommended) {
      if (s.recommended.key === 'narrow') setNarrowSpec({ ...s.recommended.spec });
      else setWideSpec({ ...s.recommended.spec });
      setActiveKey(s.recommended.key);
    }
    // 切换样文后把原文编辑器与镜像滚动复位（会触发 scroll 同步镜像）
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (ta) {
        ta.setSelectionRange(0, 0);
        ta.scrollTop = 0;
        ta.scrollLeft = 0;
      }
    });
  }, []);

  const handleResetSpecs = useCallback(() => {
    setWideSpec({ ...DEFAULT_WIDE });
    setNarrowSpec({ ...DEFAULT_NARROW });
  }, []);

  return (
    <div className="app-shell">
      <header className="topbar no-print">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ⠿
          </span>
          <div className="brand-text">
            <h1>图书角英文盲文标签 · 双栏校样页</h1>
            <p>React + TypeScript ｜ 英文一级（不缩写）盲文 ｜ 原文 ↔ 点格双向对照 ｜ 宽版 / 窄版换行比对</p>
          </div>
        </div>
        <div className="topbar-actions">
          <button type="button" className="ghost-btn" onClick={() => setCodeTableOpen(true)}>
            点码表
          </button>
          <button type="button" className="primary-btn" onClick={() => window.print()}>
            🖨 打印当前校样
          </button>
        </div>
      </header>

      <div className="sample-bar no-print">
        <span className="sample-bar-label">内置样文</span>
        <div className="sample-chips" role="group" aria-label="内置样文">
          {SAMPLES.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`sample-chip${sampleId === s.id ? ' is-active' : ''}`}
              onClick={() => loadSample(s)}
              title={s.description}
            >
              {s.name}
            </button>
          ))}
        </div>
        {activeSample && <span className="sample-desc">{activeSample.description}</span>}
      </div>

      <main className="workspace">
        {/* 左栏：原文 */}
        <section className="source-column">
          <div className="card source-card">
            <div className="card-head no-print">
              <h2>① 原文</h2>
              <span className="card-head-meta">
                {source.length} 字符 · {doc.unsupported.length} 个暂不支持
              </span>
            </div>
            <SourceEditor
              value={source}
              selection={sel}
              unsupported={doc.unsupported}
              textareaRef={textareaRef}
              onChange={handleSourceChange}
              onSelectionChange={handleSelectionChange}
            />
            <div className="source-foot no-print">
              <p className="tip-line">
                在原文里拖选一个词或一段文字，右栏会高亮对应点格并可跨页跳转；点击右侧点格可反查它来自哪个原文字符，
                琥珀色「提」格是程序添加的提示点。
              </p>
              <UnsupportedPanel marks={doc.unsupported} onLocate={handleUnsupportedLocate} />
            </div>
          </div>
        </section>

        {/* 右栏：校样 */}
        <section className="proof-column">
          <div className="proof-controls no-print">
            <div className="card control-card">
              <SpecControls
                activeKey={activeKey}
                wideSpec={wideSpec}
                narrowSpec={narrowSpec}
                onActiveKeyChange={setActiveKey}
                onSpecChange={(key, spec) => (key === 'wide' ? setWideSpec(spec) : setNarrowSpec(spec))}
                onResetDefaults={handleResetSpecs}
              />
            </div>

            <div className="card diff-card">
              <DiffPanel
                diff={diff}
                activeKey={activeKey}
                edgeHits={activeEdgeHits}
                showMoveMarks={showMoveMarks}
                onToggleMoveMarks={setShowMoveMarks}
                onSegmentSelect={handleSegmentSelect}
                onLocateIn={handleLocateInSpec}
                onEdgeSelect={handleEdgeSelect}
              />
            </div>

            <div className="card inspector-card">
              <InspectorBar placed={inspectedPlaced} onLocateSource={handleLocateCellSource} onClose={() => setInspectCellId(null)} />
              <SelectionBar
                selStart={sel.start}
                selEnd={sel.end}
                sourceLength={source.length}
                snippet={snippet}
                matches={matches}
                matchCursor={cursor}
                onPrev={() => gotoMatch(-1)}
                onNext={() => gotoMatch(1)}
                onClear={() => applySourceSelection(sel.end, sel.end, false)}
              />
            </div>
          </div>

          <div className="proof-stage card">
            <div className="proof-scroll">
              <ProofView
                layout={activeLayout}
                specLabel={specLabel}
                sampleName={activeSample?.name ?? '自定义原文'}
                matchIds={matchIds}
                inspectCellId={inspectCellId}
                movedOffsets={diff.movedOffsets}
                flashCellId={flashCellId}
                showMoveMarks={showMoveMarks}
                onCellClick={handleCellClick}
              />
            </div>
          </div>
        </section>
      </main>

      <footer className="app-footer no-print">
        <span>点码约定：英文一级（不缩写）盲文 · 字母 a–z 标准点形 · 数字前加 ⠼(3456) · 大写字母前加 ⠠(6)</span>
        <span>排版规则：词组间优先换行，长词按簇拆分，提示点跟随所修饰字符</span>
      </footer>

      <CodeTableModal open={codeTableOpen} onClose={() => setCodeTableOpen(false)} />
    </div>
  );
}
