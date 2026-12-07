import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Stage from './components/Stage';
import Inspector from './components/Inspector';
import { CLOCKS, getClock } from './clockData';
import { computeLayout } from './layout';
import { buildExportSvg, downloadSvg } from './exportSvg';
import {
  gidOf,
  SIZE_PRESETS,
  type AnnEdit,
  type AnchorsState,
  type GeomSnapshot,
  type ManualState,
  type Pt,
} from './types';

const EMPTY_MANUAL: Record<string, number> = {};
const clampZoom = (z: number) => Math.max(0.5, Math.min(2.6, z));

const STORAGE_KEY = 'wallclock-annotation-studio:v1';

interface PersistedState {
  edits?: Record<string, AnnEdit>;
  anchors?: AnchorsState;
  manual?: ManualState;
}

function loadPersisted(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function initialEdits(): Record<string, AnnEdit> {
  const out: Record<string, AnnEdit> = {};
  for (const c of CLOCKS) {
    for (const a of c.annotations) {
      out[gidOf(c.id, a.id)] = { title: a.title, body: a.body, side: a.side };
    }
  }
  return out;
}

function cloneSnap(s: GeomSnapshot): GeomSnapshot {
  return { anchors: structuredClone(s.anchors), manual: structuredClone(s.manual) };
}

export default function App() {
  const [clockId, setClockId] = useState(CLOCKS[0].id);
  const clock = getClock(clockId);

  const [sizeKey, setSizeKey] = useState(SIZE_PRESETS[0].key);
  const size = SIZE_PRESETS.find((s) => s.key === sizeKey) ?? SIZE_PRESETS[0];

  const [zoom, setZoom] = useState(1);
  const [selectedGid, setSelectedGid] = useState<string | null>(
    gidOf(CLOCKS[0].id, CLOCKS[0].annotations[0].id),
  );

  // Text content / side edits live outside geometry history: undoing a drag
  // must never roll back typing. Geometry + content are persisted locally so a
  // refresh keeps the working arrangement (undo stacks stay session-only).
  const [persisted] = useState(loadPersisted);
  const [edits, setEdits] = useState<Record<string, AnnEdit>>(() => ({
    ...initialEdits(),
    ...(persisted.edits ?? {}),
  }));
  const [anchors, setAnchors] = useState<AnchorsState>(() => persisted.anchors ?? {});
  const [manual, setManual] = useState<ManualState>(() => persisted.manual ?? {});

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ edits, anchors, manual }));
    } catch {
      /* storage unavailable (private mode / quota) — the app still works */
    }
  }, [edits, anchors, manual]);

  // Geometry-only undo stacks (one drag gesture = one snapshot).
  const pastRef = useRef<GeomSnapshot[]>([]);
  const futureRef = useRef<GeomSnapshot[]>([]);
  const [undoDepth, setUndoDepth] = useState(0);
  const stateRef = useRef<GeomSnapshot>({ anchors: {}, manual: {} });
  stateRef.current = { anchors, manual };

  const scrollRef = useRef<HTMLDivElement>(null);

  const manualForSize = manual[sizeKey] ?? EMPTY_MANUAL;

  const numberFor = useCallback(
    (cid: string, annId: string) => {
      const c = CLOCKS.find((x) => x.id === cid);
      const idx = c?.annotations.findIndex((a) => a.id === annId) ?? 0;
      return idx + 1;
    },
    [],
  );

  const layout = useMemo(
    () =>
      computeLayout({
        W: size.w,
        H: size.h,
        clock,
        edits,
        anchors,
        manualForSize,
        numberFor,
      }),
    [size.w, size.h, clock, edits, anchors, manualForSize, numberFor],
  );

  // --- geometry history -----------------------------------------------------
  const pushGestureSnapshot = useCallback(() => {
    pastRef.current.push(cloneSnap(stateRef.current));
    if (pastRef.current.length > 60) pastRef.current.shift();
    futureRef.current = [];
    setUndoDepth(pastRef.current.length);
  }, []);

  const undo = useCallback(() => {
    const prev = pastRef.current.pop();
    if (!prev) return;
    futureRef.current.push(cloneSnap(stateRef.current));
    setAnchors(prev.anchors);
    setManual(prev.manual);
    setUndoDepth(pastRef.current.length);
  }, []);

  const redo = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) return;
    pastRef.current.push(cloneSnap(stateRef.current));
    setAnchors(next.anchors);
    setManual(next.manual);
    setUndoDepth(pastRef.current.length);
  }, []);

  const canUndo = undoDepth > 0;

  // Ctrl/Cmd+Z / Shift+Ctrl+Z, but leave textarea native undo alone.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.key.toLowerCase() !== 'z') return;
      const t = e.target as HTMLElement | null;
      const typing =
        t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (typing) return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  // --- state mutations ------------------------------------------------------
  const switchClock = (id: string) => {
    setClockId(id);
    const c = getClock(id);
    setSelectedGid(gidOf(id, c.annotations[0].id));
  };

  const updateEdit = useCallback((gid: string, patch: Partial<AnnEdit>) => {
    setEdits((prev) => ({ ...prev, [gid]: { ...prev[gid], ...patch } }));
  }, []);

  const handleAnchorMove = useCallback((gid: string, local: Pt) => {
    const sep = gid.indexOf('::');
    const cid = gid.slice(0, sep);
    const annId = gid.slice(sep + 2);
    setAnchors((prev) => ({
      ...prev,
      [cid]: { ...(prev[cid] ?? {}), [annId]: local },
    }));
  }, []);

  const handleCardMove = useCallback(
    (gid: string, topY: number) => {
      setManual((prev) => ({
        ...prev,
        [sizeKey]: { ...(prev[sizeKey] ?? {}), [gid]: topY },
      }));
    },
    [sizeKey],
  );

  const togglePin = useCallback(
    (gid: string) => {
      const current = manual[sizeKey]?.[gid];
      setManual((prev) => {
        const row = { ...(prev[sizeKey] ?? {}) };
        if (typeof current === 'number') {
          delete row[gid];
        } else {
          const card = layout.cards[gid];
          if (card) row[gid] = card.y;
        }
        return { ...prev, [sizeKey]: row };
      });
    },
    [manual, sizeKey, layout],
  );

  const resetAnchor = useCallback(
    (gid: string) => {
      pushGestureSnapshot();
      const sep = gid.indexOf('::');
      const cid = gid.slice(0, sep);
      const annId = gid.slice(sep + 2);
      setAnchors((prev) => {
        const row = { ...(prev[cid] ?? {}) };
        delete row[annId];
        return { ...prev, [cid]: row };
      });
    },
    [pushGestureSnapshot],
  );

  const handleExport = useCallback(() => {
    const svg = buildExportSvg({ clock, layout });
    downloadSvg(svg, `挂钟标注-${clock.name}-${size.key}-${size.w}x${size.h}.svg`);
  }, [clock, layout, size]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            🕰️
          </span>
          <div className="brand-text">
            <strong>挂钟说明图标注台</strong>
            <small>React + TypeScript 本地网页 · 线稿挂钟标注排版</small>
          </div>
        </div>

        <div className="ctl-group clock-tabs" role="tablist" aria-label="选择挂钟图">
          {CLOCKS.map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={c.id === clockId}
              className={`seg-btn clock-tab${c.id === clockId ? ' active' : ''}`}
              onClick={() => switchClock(c.id)}
              title={c.tagline}
            >
              <span className="clock-tab-name">{c.name}</span>
              <span className="clock-tab-sub">{c.tagline.split(' · ')[0]}</span>
            </button>
          ))}
        </div>

        <div className="ctl-group">
          <span className="ctl-label">画幅</span>
          <div className="seg" role="group" aria-label="可用画幅尺寸">
            {SIZE_PRESETS.map((s) => (
              <button
                key={s.key}
                className={s.key === sizeKey ? 'active' : ''}
                onClick={() => setSizeKey(s.key)}
                title={s.hint}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <div className="ctl-group zoom-group">
          <button
            className="icon-btn"
            aria-label="缩小"
            onClick={() => setZoom((z) => clampZoom(z - 0.15))}
          >
            −
          </button>
          <button className="zoom-label" onClick={() => setZoom(1)} title="重置为 100%">
            {Math.round(zoom * 100)}%
          </button>
          <button
            className="icon-btn"
            aria-label="放大"
            onClick={() => setZoom((z) => clampZoom(z + 0.15))}
          >
            +
          </button>
        </div>

        <div className="topbar-spacer" />

        <button className="btn" onClick={undo} disabled={!canUndo} title="撤销上一笔拖动（⌘/Ctrl + Z）">
          ↶ 撤销
        </button>
        <button className="btn btn-primary" onClick={handleExport}>
          ⬇ 导出当前尺寸 SVG
        </button>
      </header>

      <div className="workspace">
        <main className="stage-area">
          <Stage
            clock={clock}
            layout={layout}
            selectedGid={selectedGid}
            zoom={zoom}
            onZoomChange={setZoom}
            onSelect={setSelectedGid}
            onGestureBegin={pushGestureSnapshot}
            onAnchorMove={handleAnchorMove}
            onCardMove={handleCardMove}
            scrollRef={scrollRef}
          />
          <div className="stage-hintbar">
            <span><b>编号圆点</b> 可拖到零件任意位置</span>
            <span><b>注释卡片</b> 拖动即固定并按画幅记忆</span>
            <span>点击零件 / 注释可高亮连线与零件</span>
            <span className="hint-zoom">⌘/Ctrl + 滚轮缩放</span>
          </div>
        </main>

        <Inspector
          clock={clock}
          edits={edits}
          anchors={anchors}
          layout={layout}
          sizeKey={sizeKey}
          manualForSize={manualForSize}
          selectedGid={selectedGid}
          canUndo={canUndo}
          onSelect={setSelectedGid}
          onEdit={updateEdit}
          onTogglePin={togglePin}
          onResetAnchor={resetAnchor}
          onUndo={undo}
        />
      </div>
    </div>
  );
}
