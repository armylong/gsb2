import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './styles.css';
import {
  PRESETS,
  DEFAULT_SCENARIO_ID,
  buildPreset,
  computeScene,
  addGroup,
  removeGroup,
  reconcileLab,
  redistributeWeights,
  applySchemeWeights,
  actualMixWeights,
  averageMixWeights,
  buildExportEnvelope,
  downloadJson,
  parseSceneJson,
  saveSceneLocal,
  loadSceneLocal,
  serializeScene,
  encodeSceneHash,
  readSceneHash,
  type Scene,
  type Trace,
  type MethodId,
} from './core';
import { LessonContext, Modal, TraceView, type LessonContextValue } from './ui';
import {
  DataTableSection,
  ChartsSection,
  StorySection,
  WeightLabSection,
  ExercisesSection,
  ExportImportSection,
  CalcDetailsSection,
  type SceneActions,
  type CrossEvent,
} from './sections';

type Theme = 'light' | 'dark';

function getInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem('simpson-quiz-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* ignore */ }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  return 'light';
}

function initialScene(theme: Theme): Scene {
  const fromHash = typeof window !== 'undefined' ? readSceneHash() : null;
  if (fromHash) return { ...fromHash, theme };
  const local = loadSceneLocal();
  if (local) return { ...local, theme };
  return { ...buildPreset(DEFAULT_SCENARIO_ID), theme };
}

const SCENARIO_HINTS: Record<string, string> = {
  normal: '每组与整体同向，乙都更高',
  simpson: '每组乙都高，合起来却反过来',
  rounding: '整数显示相同，精确差 0.30pp',
  equal: '两个整体分数严格相等',
  errors: '小样本 · 零分母 · 过关数越界',
};

interface ToastItem {
  id: number;
  message: string;
  kind: 'ok' | 'err';
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [scene, setScene] = useState<Scene>(() => initialScene(theme));
  const analysis = useMemo(() => computeScene(scene), [scene]);

  const [trace, setTrace] = useState<Trace | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [crossEvent, setCrossEvent] = useState<CrossEvent | null>(null);

  const suppressCrossRef = useRef(false);
  const prevDeltaRef = useRef<{ sign: number | null; pp: number | null }>({
    sign: analysis.deltaSign,
    pp: analysis.deltaPp,
  });
  const toastIdRef = useRef(0);

  /* 主题应用 */
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('simpson-quiz-theme', theme); } catch { /* ignore */ }
    setScene((s) => (s.theme === theme ? s : { ...s, theme }));
  }, [theme]);

  /* 自动保存当前场景 */
  useEffect(() => {
    saveSceneLocal(scene);
  }, [scene]);

  /* 跨零监视：只在差值符号真正变化时提示；载入/导入场景时重置基线，不弹旧账 */
  useEffect(() => {
    const cur = { sign: analysis.deltaSign === null ? null : (analysis.deltaSign as number), pp: analysis.deltaPp };
    if (suppressCrossRef.current) {
      suppressCrossRef.current = false;
      prevDeltaRef.current = cur;
      return;
    }
    const prev = prevDeltaRef.current;
    if (prev.sign !== null && cur.sign !== null && prev.sign !== cur.sign) {
      setCrossEvent({ id: Date.now(), fromPp: prev.pp, toPp: cur.pp });
    }
    prevDeltaRef.current = cur;
  }, [analysis]);

  const toast = useCallback((message: string, kind: 'ok' | 'err' = 'ok') => {
    toastIdRef.current += 1;
    const id = toastIdRef.current;
    setToasts((t) => [...t.slice(-2), { id, message, kind }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3800);
  }, []);

  const requestFocus = useCallback((id: string, scrollToRow = true) => {
    setFocusId(id);
    if (scrollToRow) {
      requestAnimationFrame(() => {
        document.getElementById(`group-row-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }, []);
  const clearFocus = useCallback(() => setFocusId(null), []);

  const loadSceneInto = useCallback((next: Scene, opts?: { scroll?: boolean; announce?: string }) => {
    suppressCrossRef.current = true;
    setCrossEvent(null);
    setFocusId(null);
    setTrace(null);
    setScene({ ...next, theme });
    if (opts?.announce) toast(opts.announce, 'ok');
    if (opts?.scroll) {
      requestAnimationFrame(() => document.getElementById('data')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  }, [theme, toast]);

  /* ---------------- 场景动作 ---------------- */

  const actions: SceneActions = {
    setCell: (gid, m: MethodId, field, value) => {
      setScene((s) => ({
        ...s,
        scenarioId: 'custom',
        groups: s.groups.map((g) => (g.id === gid ? { ...g, [m]: { ...g[m], [field]: value } } : g)),
      }));
    },
    setGroupName: (gid, name) => {
      setScene((s) => ({ ...s, scenarioId: 'custom', groups: s.groups.map((g) => (g.id === gid ? { ...g, name } : g)) }));
    },
    toggleInclude: (gid) => {
      setScene((s) => ({
        ...s,
        scenarioId: 'custom',
        groups: s.groups.map((g) => (g.id === gid ? { ...g, included: !g.included } : g)),
      }));
    },
    addGroup: () => setScene((s) => addGroup(s)),
    removeGroup: (id) => {
      setFocusId((f) => (f === id ? null : f));
      setScene((s) => removeGroup(s, id));
    },
    setWeightPct: (index, pct) => {
      setScene((s) => {
        const weights = redistributeWeights(s.lab.weights, s.lab.locked, index, pct);
        return { ...s, scenarioId: 'custom', lab: { ...s.lab, weights } };
      });
    },
    toggleLock: (index) => {
      setScene((s) => ({
        ...s,
        scenarioId: 'custom',
        lab: { ...s.lab, locked: s.lab.locked.map((v, i) => (i === index ? !v : v)) },
      }));
    },
    setCohort: (value) => {
      setScene((s) => ({ ...s, lab: { ...s.lab, cohortN: value } }));
    },
    applyScheme: (kind) => {
      setScene((s) => {
        let lab = s.lab;
        if (kind === 'uniform') lab = applySchemeWeights(s, s.groups.map(() => 1 / s.groups.length));
        else if (kind === 'actualA') lab = applySchemeWeights(s, actualMixWeights(s, 'A'));
        else if (kind === 'actualB') lab = applySchemeWeights(s, actualMixWeights(s, 'B'));
        else if (kind === 'average') lab = applySchemeWeights(s, averageMixWeights(s));
        else if (kind === 'unlockAll') lab = { ...s.lab, locked: s.lab.locked.map(() => false) };
        return { ...s, scenarioId: 'custom', lab: reconcileLab(lab, s.groups.length) };
      });
    },
    loadPreset: (id) => {
      const preset = buildPreset(id);
      loadSceneInto(preset, { scroll: true, announce: `已载入场景：${PRESETS.find((p) => p.id === id)?.label ?? id}` });
    },
    importFile: async (file) => {
      try {
        const text = await file.text();
        const parsed = parseSceneJson(text);
        loadSceneInto(parsed, { announce: '场景导入成功，计算明细已按新计数重新生成' });
        return { ok: true, message: `已导入「${parsed.scenarioId}」：${parsed.groups.length} 个起点组，图表与说明已同步。` };
      } catch (e) {
        return { ok: false, message: `导入失败：${e instanceof Error ? e.message : '无法解析该 JSON 文件'}` };
      }
    },
    exportScene: () => {
      downloadJson(`simpson-scene-${scene.scenarioId}-${new Date().toISOString().slice(0, 10)}.json`, buildExportEnvelope(scene, analysis));
      toast('已下载场景 JSON（含全部计算明细）');
    },
    copyJson: async () => {
      const text = serializeScene(scene);
      try {
        await navigator.clipboard.writeText(text);
        toast('场景 JSON 已复制到剪贴板');
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); toast('场景 JSON 已复制'); } catch { toast('复制失败，请改用下载', 'err'); }
        ta.remove();
      }
    },
    copyLink: async () => {
      const url = `${window.location.origin}${window.location.pathname}${encodeSceneHash(scene)}`;
      try {
        await navigator.clipboard.writeText(url);
        toast('可重开链接已复制：打开即恢复当前场景');
      } catch {
        window.prompt('复制下面的链接即可重开当前场景：', url);
      }
    },
  };

  const setPrecision = useCallback((p: 0 | 1 | 2) => {
    setScene((s) => ({ ...s, precision: p }));
  }, []);

  const ctxValue: LessonContextValue = {
    theme,
    focusId,
    requestFocus,
    clearFocus,
    openTrace: setTrace,
    toast,
  };

  return (
    <LessonContext.Provider value={ctxValue}>
      <div className="app" id="top">
        <header className="topbar">
          <div className="wrap topbar-inner">
            <a className="brand" href="#top">
              <span className="brand-mark" aria-hidden>悖</span>
              <span>
                辛普森悖论互动课
                <small>数据课 · 虚构测验过关人数</small>
              </span>
            </a>
            <nav className="nav-links" aria-label="页面导航">
              <a href="#data">01 数据</a>
              <a href="#charts">02 图表</a>
              <a href="#story">03 方向</a>
              <a href="#lab">04 权重实验</a>
              <a href="#exercises">05 练习</a>
              <a href="#io">06 导出</a>
            </nav>
            <button
              type="button"
              className="theme-btn"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              aria-label={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
              title={theme === 'light' ? '深色模式' : '浅色模式'}
            >
              {theme === 'light' ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                </svg>
              )}
            </button>
          </div>
        </header>

        <main>
          <div className="wrap">
            <header className="hero">
              <span className="hero-kicker">📊 数据思维 · 辛普森悖论（Simpson’s Paradox）</span>
              <h1>
                分开看，两组都提高了；<br />
                合在一起，<span className="flip-word">为什么反而反过来？</span>
              </h1>
              <p className="lead">
                用一场虚构测验的过关人数做实验：亲手填写两种复习做法在不同起点组里的尝试数与过关数，
                拖动人数权重、排除某个起点组、切换显示精度，亲眼看到整体差异跨过零的那一刻——
                并把这组数和计算明细导出，下次打开还是同一堂课。
              </p>
              <div className="hero-meta">
                <span className="meta-pill"><span className="dot" />全部为虚构人数，无学生个人资料</span>
                <span className="meta-pill">5 个可载入场景 · 3 个课堂练习</span>
                <span className="meta-pill">每个比例都能追溯到分子分母</span>
                <span className="meta-pill">支持导出 JSON / 链接重开</span>
              </div>
            </header>

            <div className="scenario-bar" role="group" aria-label="场景选择">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="scenario-chip"
                  aria-pressed={scene.scenarioId === p.id}
                  onClick={() => actions.loadPreset(p.id)}
                >
                  <span className="chip-title">{p.label}</span>
                  <span className="chip-hint">{SCENARIO_HINTS[p.id] ?? p.short}</span>
                </button>
              ))}
              <div className="precision-control" role="group" aria-label="百分比显示精度">
                <span>百分比精度</span>
                <span className="seg">
                  {([0, 1, 2] as const).map((p) => (
                    <button key={p} type="button" aria-pressed={scene.precision === p} onClick={() => setPrecision(p)}>
                      {p === 0 ? '整数' : `${p} 位`}
                    </button>
                  ))}
                </span>
              </div>
            </div>

            <DataTableSection scene={scene} analysis={analysis} actions={actions} />
            <ChartsSection analysis={analysis} />
            <StorySection scene={scene} analysis={analysis} actions={actions} crossEvent={crossEvent} onDismissCross={() => setCrossEvent(null)} />
            <WeightLabSection scene={scene} analysis={analysis} actions={actions} />
            <ExercisesSection actions={actions} />
            <ExportImportSection actions={actions} />
            <CalcDetailsSection scene={scene} analysis={analysis} />
          </div>
        </main>

        <footer className="site-footer">
          <div className="wrap footer-grid">
            <p>
              辛普森悖论互动课 · 为数据课教学设计。所有测验、起点组与人数均为虚构，不对应任何真实学生；
              全部计算在浏览器本地完成，不上传数据。图表配色采用经过色盲与对比度校验的参考调色板，并提供表格视图与键盘操作。
            </p>
            <p className="num" style={{ whiteSpace: 'nowrap' }}>React + TypeScript + 手写 SVG</p>
          </div>
        </footer>

        {trace ? (
          <Modal title={trace.title} onClose={() => setTrace(null)}>
            <TraceView trace={trace} />
          </Modal>
        ) : null}

        <div className="toast-stack" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast ${t.kind === 'err' ? 'err' : ''}`} role="status">{t.message}</div>
          ))}
        </div>
      </div>
    </LessonContext.Provider>
  );
}
