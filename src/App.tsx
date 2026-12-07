import { useEffect, useMemo, useRef, useState } from "react";
import Controls from "./components/Controls.tsx";
import LightCurve, { ChartLegend } from "./components/LightCurve.tsx";
import StarDisk from "./components/StarDisk.tsx";
import { useElementWidth } from "./hooks/useElementWidth.ts";
import { loadState, saveState, type PersistedState, type ThemeMode } from "./lib/persist.ts";
import {
  PRESETS,
  TIME_HALF,
  buildCsv,
  defaultStateFor,
  evaluateSampling,
  formatNumber,
  formatPercent,
  formatSignedTime,
  formatTime,
  getGeometry,
  sampleScene,
  statusShort,
  statusText,
  type AlignMode,
  type ExerciseState,
  type SceneParams,
} from "./lib/transit.ts";

function downloadCsv(filename: string, text: string) {
  const blob = new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  if (mode === "auto") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", mode);
}

export default function App() {
  const [state, setState] = useState<PersistedState>(() => loadState());
  const current = state.exercises[state.selected] ?? defaultStateFor(PRESETS[0]);
  const preset = PRESETS.find((p) => p.id === state.selected) ?? PRESETS[0];

  const [curveRef, curveWidth] = useElementWidth<HTMLDivElement>();
  const [diskRef, diskWidth] = useElementWidth<HTMLDivElement>();
  const [showTable, setShowTable] = useState(false);
  const [exported, setExported] = useState(false);
  const exportTimer = useRef<number | null>(null);

  useEffect(() => {
    saveState(state);
  }, [state]);

  useEffect(() => {
    applyTheme(state.theme);
  }, [state.theme]);

  useEffect(() => {
    return () => {
      if (exportTimer.current !== null) window.clearTimeout(exportTimer.current);
    };
  }, []);

  const geometry = useMemo(() => getGeometry(current.params), [current.params]);
  const sampling = useMemo(
    () => evaluateSampling(current.params, current.n),
    [current.params, current.n],
  );
  const refGeometry = useMemo(
    () => (current.ref ? getGeometry(current.ref.params) : null),
    [current.ref],
  );
  const refSamples = useMemo(
    () => (current.ref ? sampleScene(current.ref.params, current.ref.n) : null),
    [current.ref],
  );
  const refShift =
    current.ref && current.align === "midpoint"
      ? current.params.t0 - current.ref.params.t0
      : 0;

  const refDeepest = refSamples
    ? refSamples.reduce((lo, p) => (p.flux < lo.flux ? p : lo), refSamples[0])
    : null;

  function mutate(fn: (ex: ExerciseState) => ExerciseState) {
    setState((prev) => ({
      ...prev,
      exercises: { ...prev.exercises, [prev.selected]: fn(prev.exercises[prev.selected]) },
    }));
  }

  function setParam(key: keyof SceneParams, value: number) {
    mutate((ex) => ({ ...ex, params: { ...ex.params, [key]: value } }));
  }

  function setSamples(n: number) {
    mutate((ex) => ({ ...ex, n }));
  }

  function setTime(t: number) {
    mutate((ex) => ({ ...ex, t }));
  }

  function setAlign(mode: AlignMode) {
    mutate((ex) => ({ ...ex, align: mode }));
  }

  function freezeRef() {
    mutate((ex) => ({
      ...ex,
      ref: {
        params: { ...ex.params },
        n: ex.n,
        origin: `${preset.short} · 冻结于 r ${formatNumber(ex.params.r, 2)} / b ${formatNumber(ex.params.b, 2)}`,
      },
    }));
  }

  function removeRef() {
    mutate((ex) => ({ ...ex, ref: null }));
  }

  function resetExercise() {
    const fresh = defaultStateFor(preset);
    if (preset.id === "coarse" || preset.id === "grazing-coarse") {
      fresh.ref = {
        params: { ...preset.params },
        n: preset.id === "coarse" ? 240 : 120,
        origin: "同一几何条件的加密采样（预置参照）",
      };
      fresh.align = "midpoint";
    }
    mutate(() => fresh);
  }

  function exportCsv() {
    const csv = buildCsv({
      title: preset.title,
      params: current.params,
      n: current.n,
      samples: sampling.samples,
      geometry,
      sampling,
      ref: current.ref,
      align: current.align,
      shift: refShift,
    });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    downloadCsv(`凌星取样-${preset.id}-${stamp}.csv`, csv);
    setExported(true);
    if (exportTimer.current !== null) window.clearTimeout(exportTimer.current);
    exportTimer.current = window.setTimeout(() => setExported(false), 2600);
  }

  const jumpTargets = [
    {
      label: "初触",
      time: geometry.firstContact,
      enabled: geometry.contacts[0].exists && geometry.contacts[0].inWindow,
    },
    {
      label: "最深",
      time: geometry.closestTime,
      enabled: true,
    },
    {
      label: "末触",
      time: geometry.lastContact,
      enabled: geometry.contacts[3].exists && geometry.contacts[3].inWindow,
    },
  ];

  const duration =
    geometry.firstContact !== null && geometry.lastContact !== null
      ? geometry.lastContact - geometry.firstContact
      : null;

  const measured = sampling.deepest;
  const geometricDepthPp = geometry.maxCovered * 100;
  const measuredDepthPp = measured.covered * 100;
  const refGeomPp = refGeometry ? refGeometry.maxCovered * 100 : null;
  const refMeasuredPp = refDeepest ? refDeepest.covered * 100 : null;

  const showSamplingWarning = sampling.missedDepthPp >= 0.05;
  const coarse = sampling.spacing > (duration ? duration / 3 : 0.9);

  return (
    <div className="page">
      <header className="masthead">
        <div>
          <div className="eyebrow">凌星 · 亮度变化</div>
          <h1>行星擦过星面时，究竟遮住了多少？</h1>
          <p>
            用一颗假行星，在均匀亮度的星面上走一条直线轨迹。在曲线上拖动时间，左下角的星面会同步移动；
            对照采样点与几何预测，看看“看起来整颗进去了”是怎样发生的，以及擦过时曲线为什么只凹一点点。
          </p>
        </div>
        <div className="masthead-tools">
          <div className="seg" role="group" aria-label="配色模式">
            {(
              [
                ["auto", "跟随系统"],
                ["light", "亮色"],
                ["dark", "暗色"],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={state.theme === mode}
                onClick={() => setState((prev) => ({ ...prev, theme: mode }))}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label="练习">
        {PRESETS.map((p) => {
          const ex = state.exercises[p.id];
          const exGeo = ex ? getGeometry(ex.params) : null;
          return (
            <button
              key={p.id}
              role="tab"
              aria-selected={state.selected === p.id}
              className="tab"
              type="button"
              onClick={() => setState((prev) => ({ ...prev, selected: p.id }))}
            >
              <span className="tab-kicker">
                {ex ? statusShort(exGeo ?? getGeometry(p.params)) : "练习"}
                {ex?.ref ? " · 有参照" : ""}
              </span>
              <span className="tab-title">{p.short}</span>
            </button>
          );
        })}
      </div>

      <div className="preset-note">
        <strong>{preset.title}</strong>
        <span>{preset.note}</span>
        <span className="saved">改动只留在本练习 · 已自动保存在本机</span>
      </div>

      <div className="workspace">
        <aside className="sidebar">
          <Controls
            params={current.params}
            n={current.n}
            ref={current.ref}
            align={current.align}
            refSamples={refSamples}
            deepest={measured}
            onParam={setParam}
            onSamples={setSamples}
            onFreeze={freezeRef}
            onRemoveRef={removeRef}
            onAlign={setAlign}
            onReset={resetExercise}
            presetTitle={preset.short}
          />
        </aside>

        <main className="main-col">
          <section className="card chart-card">
            <div className="card-head chart-head">
              <h2>光度曲线</h2>
              <ChartLegend hasRef={!!current.ref} hasContact={geometry.status !== "miss"} />
            </div>
            <div className="card-body" style={{ paddingBottom: 10 }}>
              <div ref={curveRef}>
                <LightCurve
                  params={current.params}
                  n={current.n}
                  ref={current.ref}
                  align={current.align}
                  t={current.t}
                  onTimeChange={setTime}
                  width={curveWidth}
                />
              </div>
            </div>
            <div className="chart-foot">
              <div className="time-control">
                <span className="time-label">时刻</span>
                <input
                  type="range"
                  min={-TIME_HALF}
                  max={TIME_HALF}
                  step={0.01}
                  value={current.t}
                  aria-label="当前时刻"
                  aria-valuetext={`t = ${formatTime(current.t, 3)}`}
                  onChange={(e) => setTime(Number(e.target.value))}
                />
                <span className="time-value">t = {formatTime(current.t, 3)}</span>
              </div>
              <div className="jump-row">
                {jumpTargets.map((j) => (
                  <button
                    key={j.label}
                    type="button"
                    className="btn small ghost"
                    disabled={!j.enabled || j.time === null}
                    onClick={() => j.time !== null && setTime(j.time)}
                  >
                    {j.label}
                  </button>
                ))}
              </div>
              <div className="spacer" />
              <button type="button" className="btn" onClick={exportCsv}>
                {exported ? "已导出 CSV" : "导出取样表 CSV"}
              </button>
              <a
                className="btn ghost"
                href="#sample-table"
                onClick={(e) => {
                  e.preventDefault();
                  setShowTable(true);
                  window.setTimeout(() => {
                    document.getElementById("sample-table")?.scrollIntoView({ block: "start", behavior: "smooth" });
                  }, 0);
                }}
              >
                查看取样表
              </a>
            </div>
          </section>

          <div className="lower-grid">
            <section className="card star-card">
              <div className="card-head">
                <h2>星面与轨迹</h2>
                <span className="sub">{statusShort(geometry)}</span>
              </div>
              <div className="star-stage" ref={diskRef}>
                <StarDisk
                  params={current.params}
                  t={current.t}
                  width={diskWidth}
                  refInfo={current.ref ? { ref: current.ref, shift: refShift } : null}
                />
              </div>
              <div className="star-foot">
                <span className="status-detail">{statusText(geometry)}</span>
                <span className="foot-time">
                  {current.ref
                    ? `叠加参照 · ${current.align === "midpoint" ? "按最暗时刻对齐" : "同一时间基准"}`
                    : "尚未冻结参照"}
                </span>
              </div>
            </section>

            <section className="card">
              <div className="card-head">
                <h2>读数与判定</h2>
                <span className="sub">均匀亮度星面</span>
              </div>
              <div className="section" style={{ paddingTop: 12 }}>
                <div className="kv-grid">
                  <div className="kv accent">
                    <div className="k">几何预计最深</div>
                    <div className="v">
                      {formatNumber(geometricDepthPp, 2)}<small>pp</small>
                    </div>
                  </div>
                  <div className="kv accent">
                    <div className="k">采样测到最深</div>
                    <div className="v">
                      {formatNumber(measuredDepthPp, 2)}<small>pp</small>
                    </div>
                  </div>
                  <div className="kv">
                    <div className="k">采样漏掉</div>
                    <div className="v">
                      {formatNumber(sampling.missedDepthPp, 2)}
                      <small>pp</small>
                    </div>
                  </div>
                  <div className="kv">
                    <div className="k">采样间隔</div>
                    <div className="v">
                      {formatNumber(sampling.spacing, 3)}
                      <small>t</small>
                    </div>
                  </div>
                  <div className="kv">
                    <div className="k">初触 t₁</div>
                    <div className="v">
                      {geometry.contacts[0].exists ? formatTime(geometry.firstContact, 3) : "—"}
                    </div>
                  </div>
                  <div className="kv">
                    <div className="k">末触 t₄</div>
                    <div className="v">
                      {geometry.contacts[3].exists ? formatTime(geometry.lastContact, 3) : "—"}
                    </div>
                  </div>
                  <div className="kv">
                    <div className="k">凌星历时</div>
                    <div className="v">
                      {duration !== null ? formatNumber(duration, 3) : "—"}
                      <small>t</small>
                    </div>
                  </div>
                  <div className="kv">
                    <div className="k">部位判定</div>
                    <div className="v" style={{ fontSize: 12.5, lineHeight: 1.4 }}>
                      {geometry.status === "miss"
                        ? "无接触"
                        : geometry.status === "full"
                          ? "全部进入"
                          : geometry.centerOutside
                            ? "中心在星外"
                            : "部分出界"}
                    </div>
                  </div>
                </div>

                <div className="events">
                  <div className="events-title">
                    <span>可确定的接触时刻</span>
                    <span>点击跳到该时刻</span>
                  </div>
                  {geometry.status === "miss" ? (
                    <div className="stat-inline">
                      <span>b &gt; 1 + r：没有任何接触时刻</span>
                    </div>
                  ) : (
                    geometry.contacts.map((c) => (
                      <button
                        key={c.key}
                        type="button"
                        className="event-row"
                        disabled={!c.exists || !Number.isFinite(c.time)}
                        onClick={() => {
                          if (Number.isFinite(c.time)) setTime(c.time);
                        }}
                        title={c.exists ? `跳到 ${c.label}` : "该阶段不存在"}
                      >
                        <span className="ev-name">
                          <span className="ev-tick" />
                          {c.label}
                        </span>
                        <span className="ev-time">
                          {c.exists ? formatSignedTime(c.time, 3) : "—"}
                        </span>
                        <span className="ev-state">
                          {!c.exists
                            ? "不存在"
                            : c.merged
                              ? "合并"
                              : c.inWindow
                                ? "窗口内"
                                : "窗口外"}
                        </span>
                      </button>
                    ))
                  )}
                </div>

                <div className="sampling-note">
                  <span className="lead">采样与最深</span>
                  {showSamplingWarning ? (
                    <>
                      固定网格 N = {current.n}，最深处附近没有落点：采样最深 {formatNumber(measuredDepthPp, 2)} pp，
                      几何最深 {formatNumber(geometricDepthPp, 2)} pp，<b>漏掉 {formatNumber(sampling.missedDepthPp, 2)} pp</b>。
                      把 N 调大或切到“加密对照”看差值如何缩小。
                    </>
                  ) : (
                    <>
                      采样间隔 {formatNumber(sampling.spacing, 3)} t，最近的一个采样点离最深处{" "}
                      {formatNumber(sampling.closestSampleGap, 2)} t；采样与几何最深相差{" "}
                      <b>{formatNumber(sampling.missedDepthPp, 3)} pp</b>。{coarse ? "间隔仍偏粗。" : "读数已经贴住几何预测。"}
                    </>
                  )}
                </div>

                {current.ref && refGeometry && (
                  <div className="sampling-note">
                    <span className="lead">与冻结参照比较</span>
                    参照最深 {formatNumber(refGeomPp ?? 0, 2)} pp（采样 {formatNumber(refMeasuredPp ?? 0, 2)} pp），
                    当前最深 {formatNumber(geometricDepthPp, 2)} pp：
                    <b>
                      差值 {formatNumber(Math.abs(geometricDepthPp - (refGeomPp ?? 0)), 2)} pp
                    </b>
                    。{current.align === "midpoint" ? "已按各自最暗时刻对齐。" : "按原始时间基准叠加。"}
                  </div>
                )}
              </div>
            </section>
          </div>

          <section className="card table-card" id="sample-table">
            <button
              type="button"
              className="table-toggle"
              aria-expanded={showTable}
              onClick={() => setShowTable((v) => !v)}
            >
              <h2>取样表</h2>
              <span className="tmeta">
                {current.n} 行{current.ref ? ` + 参照 ${current.ref.n} 行` : ""} · 与 CSV 内容一致
                <span className="caret" aria-hidden="true">
                  ▶
                </span>
              </span>
            </button>
            {showTable && (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">曲线</th>
                      <th scope="col">时刻 t</th>
                      <th scope="col">相对亮度</th>
                      <th scope="col">遮挡比例</th>
                      <th scope="col">亮度下降 (pp)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sampling.samples.map((p) => {
                      const isDeepest =
                        p.t === measured.t && p.covered === measured.covered;
                      return (
                        <tr key={`cur-${p.t}`} className={isDeepest ? "deepest" : undefined}>
                          <td>当前</td>
                          <td>{formatTime(p.t, 3)}</td>
                          <td>{formatNumber(p.flux, 4)}</td>
                          <td>{formatPercent(p.covered, 2)}</td>
                          <td>
                            {formatNumber(p.covered * 100, 2)}
                            {isDeepest && <span className="mark">最深</span>}
                          </td>
                        </tr>
                      );
                    })}
                    {refSamples &&
                      refSamples.map((p) => (
                        <tr key={`ref-${p.t}`} className="muted-cell">
                          <td>参照</td>
                          <td>{formatTime(p.t + refShift, 3)}</td>
                          <td>{formatNumber(p.flux, 4)}</td>
                          <td>{formatPercent(p.covered, 2)}</td>
                          <td>{formatNumber(p.covered * 100, 2)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <p className="foot-note">
            模型：恒星半径取 1 R*，星面亮度均匀；遮挡比例 = 行星圆与星面圆的重叠面积 / 星面面积，
            相对亮度 = 1 − 遮挡比例。时间窗口固定为 [−3, 3]，采样使用等间隔网格；
            曲线按解析遮挡面积绘制，采样点只是在这条曲线上取值。
          </p>
        </main>
      </div>
    </div>
  );
}


