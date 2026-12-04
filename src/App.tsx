import { useEffect, useMemo, useRef, useState } from 'react';
import Canvas from './components/Canvas';
import ReadingsPanel from './components/ReadingsPanel';
import ControlPanel, { type FileStatus } from './components/ControlPanel';
import VerifyPanel from './components/VerifyPanel';
import { analyze, findBalanceAngle } from './physics/solve';
import { defaultCase, type Preset } from './physics/presets';
import {
  downloadCaseFile,
  parseCaseText,
  readFileAsText,
} from './physics/caseFile';
import type {
  CaseState,
  FrameSpec,
  GhostPose,
  LegId,
  Mode,
  PivotKey,
  Vec,
} from './physics/types';

interface Notice {
  kind: 'ok' | 'error' | 'info';
  text: string;
}

export default function App() {
  const [caseState, setCaseState] = useState<CaseState>(() => defaultCase());
  const [ghost, setGhost] = useState<GhostPose | null>(null);
  const [selectedLeg, setSelectedLeg] = useState<LegId | null>(null);
  const [activePresetId, setActivePresetId] = useState<string | null>('single-sym');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [fileStatus, setFileStatus] = useState<FileStatus | null>(null);
  const noticeTimer = useRef<number | null>(null);

  const analysis = useMemo(() => analyze(caseState), [caseState]);

  useEffect(() => {
    if (!notice) return;
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 7000);
    return () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    };
  }, [notice]);

  const showNotice = (n: Notice) => setNotice(n);

  // ---------- 状态更新 ----------
  const patchFrame = (patch: Partial<FrameSpec>) => {
    setActivePresetId(null);
    setCaseState((c) => ({ ...c, frame: { ...c.frame, ...patch } }));
  };
  const patchSupport = (key: PivotKey, patch: Partial<Vec>) => {
    setActivePresetId(null);
    setCaseState((c) => ({
      ...c,
      supports: { ...c.supports, [key]: { ...c.supports[key], ...patch } },
    }));
  };
  const setMode = (mode: Mode) => {
    setActivePresetId(null);
    setCaseState((c) => ({ ...c, mode }));
  };
  const setWireTotal = (t: number) => {
    setActivePresetId(null);
    setCaseState((c) => {
      const ratio = c.wire.total > 0 ? c.wire.leftLen / c.wire.total : 0.5;
      const left = Math.min(t, Math.max(0, t * ratio));
      return { ...c, wire: { total: t, leftLen: Math.round(left * 100) / 100 } };
    });
  };
  const setLeftLen = (l: number) => {
    setActivePresetId(null);
    setCaseState((c) => ({
      ...c,
      wire: { ...c.wire, leftLen: Math.min(c.wire.total, Math.max(0, l)) },
    }));
  };

  // ---------- 样例 / 文件 ----------
  const loadPreset = (p: Preset) => {
    setCaseState(p.build());
    setGhost(p.ghost ?? null);
    setSelectedLeg(null);
    setActivePresetId(p.id);
    setFileStatus(null);
    showNotice({ kind: 'info', text: `已载入样例「${p.name}」。${p.hint}` });
  };

  const handleSave = () => {
    try {
      downloadCaseFile(caseState);
      const text = `已导出案例文件 hangframe-case-*.json（含坐标、框尺寸、重心、支点与挂线设置）。`;
      setFileStatus({ kind: 'ok', text });
      showNotice({ kind: 'ok', text: '当前案例已保存为 JSON 小文件，可用「打开案例文件」重新载入。' });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setFileStatus({ kind: 'error', text: `保存失败：${msg}` });
    }
  };

  const openFile = async (file: File) => {
    try {
      const text = await readFileAsText(file);
      const res = parseCaseText(text);
      if (!res.ok) {
        setFileStatus({ kind: 'error', text: `打开「${file.name}」失败：${res.error}` });
        showNotice({ kind: 'error', text: `文件打开失败：${res.error}` });
        return;
      }
      setCaseState(res.state);
      setGhost(null);
      setSelectedLeg(null);
      setActivePresetId(null);
      setFileStatus({ kind: 'ok', text: `已打开「${file.name}」：坐标、框尺寸与挂线设置均已恢复。` });
      showNotice({ kind: 'ok', text: `案例文件「${file.name}」已重新打开。` });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setFileStatus({ kind: 'error', text: `读取失败：${msg}` });
      showNotice({ kind: 'error', text: `文件读取失败：${msg}` });
    }
  };

  // ---------- 重新找平（保留调整前残影） ----------
  const handleRelevel = () => {
    const root = findBalanceAngle(caseState);
    const cur = caseState.frame.angleDeg;
    if (root === null) {
      showNotice({
        kind: 'error',
        text: '在当前线长与支点下找不到平衡角：转动会让某段线够不到时，请先把该头挂线调长（放松），或移动支点 / 重心后再找平。',
      });
      return;
    }
    if (Math.abs(root - cur) < 0.05) {
      showNotice({ kind: 'ok', text: '当前角度已在平衡位置附近，无需再找平。' });
      return;
    }
    setGhost({
      center: { ...caseState.frame.center },
      angleDeg: cur,
      comOffset: { ...caseState.frame.comOffset },
      label: '调整前位置',
    });
    setCaseState((c) => ({ ...c, frame: { ...c.frame, angleDeg: Math.round(root * 100) / 100 } }));
    showNotice({
      kind: 'ok',
      text: `已找平到 ${root >= 0 ? '+' : ''}${root.toFixed(1)}°，调整前的框位保留为灰色虚线残影；若出现交叉或重心越界，旧读数会自动作废。`,
    });
  };

  return (
    <div
      className="app-root"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const file = e.dataTransfer.files?.[0];
        if (file) void openFile(file);
      }}
    >
      <header className="app-header">
        <div>
          <h1>
            展板挂法实验室 <span className="accent">·</span> 单点与两点
          </h1>
          <p className="sub">
            正面看框子一样平，背后的挂线与挂点不一样 —— 拖动支点 / 重心，调线长松紧，看框能否停住。
            全部数值使用统一练习单位 <b>u</b>（长度）与 <b>F</b>（力），画框为自带虚构框。
          </p>
        </div>
        <div className="header-actions">
          <button type="button" onClick={handleSave}>
            保存案例文件
          </button>
          <button type="button" onClick={() => document.getElementById('open-file-input')?.click()}>
            打开案例文件
          </button>
          <input
            id="open-file-input"
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void openFile(file);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      {notice && (
        <div className="notice-bar">
          <div className={`notice-inner ${notice.kind === 'error' ? 'error' : notice.kind === 'ok' ? 'ok' : ''}`}>
            <span aria-hidden>{notice.kind === 'error' ? '⚠' : notice.kind === 'ok' ? '✓' : 'ℹ'}</span>
            <span>{notice.text}</span>
            <button type="button" className="small ghost-btn" onClick={() => setNotice(null)} aria-label="关闭提示">
              知道了
            </button>
          </div>
        </div>
      )}

      <main className="layout">
        <div className="left-col">
          <section className="card canvas-card">
            <Canvas
              state={caseState}
              analysis={analysis}
              ghost={ghost}
              selectedLeg={selectedLeg}
              onSelectLeg={setSelectedLeg}
              onMovePivot={patchSupport}
              onMoveCom={(local) => patchFrame({ comOffset: local })}
              onMoveFrame={(center) => patchFrame({ center })}
              onSetAngle={(deg) => patchFrame({ angleDeg: deg })}
            />
            <div className="canvas-hint">
              <span>🖱 拖动支点圆点 / 重心 ✛ / 框身 / 框顶 ↻ 手柄</span>
              <span>
                拖动画布元素时按住 <kbd>Shift</kbd> 不吸附
              </span>
              <span>点击图中任一段线，右侧对应读数高亮</span>
            </div>
          </section>

          <VerifyPanel />

          <section className="card model-note">
            <h2>模型与单位说明</h2>
            <ul>
              <li>
                坐标为正视图平面坐标：<b>x 向右、y 向下</b>，刻度每大格 10 u、每小格 2 u；所有尺寸、线长、缺口均以 u 计。
              </li>
              <li>
                两种挂法共用同一套两段线模型：左段连框背接线点 A 与左侧墙面支点，右段连 B 与右侧支点；
                单点挂法中两段共用同一个墙支点 P（即一根线在 P 两侧的两段）。
              </li>
              <li>
                挂线视为理想柔性线：只受拉、方向沿「接线点→支点」直线；张力由力平衡联立求出，
                再算关于重心 G 的合力矩 M_G 判断当前角度能否停留；「重新找平」搜索 M_G=0 的平衡转角。
              </li>
              <li>
                线长设置 ℓ 是该段可用长度：ℓ ≥ 跨距 d 才够到支点并绷直受力；ℓ &lt; d 时画红色缺口，该段不参与受力。
                张力大小由几何与框重决定，松紧只决定「是否绷上 / 余量多少」。
              </li>
              <li>
                绿色竖带是支点水平有效范围（单点退化为 P 的竖线）；重心投影越出范围、或左右挂线 proper 相交时，
                配置判为无效，面板中的平衡读数立即作废（图中仍保留几何方向供观察）。
              </li>
              <li>
                样例数值均可手算复核：单点对称 T=5√2；两点 3-4-5 对称 T=6.25、支点竖向各 5；
                重心右偏 6u 的竖直绳样例 T_L=4 / T_R=6。下方核算面板与 <code>npm run verify</code> 跑同一套检查。
              </li>
            </ul>
          </section>
        </div>

        <div className="right-col">
          <ReadingsPanel
            analysis={analysis}
            weight={caseState.frame.weight}
            selectedLeg={selectedLeg}
            onSelectLeg={setSelectedLeg}
          />
          <ControlPanel
            state={caseState}
            analysis={analysis}
            activePresetId={activePresetId}
            hasGhost={ghost !== null}
            fileStatus={fileStatus}
            onMode={setMode}
            onFrame={patchFrame}
            onSupport={patchSupport}
            onWireTotal={setWireTotal}
            onLeftLen={setLeftLen}
            onAngle={(deg) => patchFrame({ angleDeg: deg })}
            onRelevel={handleRelevel}
            onClearGhost={() => setGhost(null)}
            onLoadPreset={loadPreset}
            onSave={handleSave}
            onOpenFile={(file) => void openFile(file)}
          />
        </div>
      </main>

      <footer className="app-footer">
        展板挂法实验室 · React + TypeScript + 纯 SVG · 本地网页，无网络依赖。
        开发：<code>npm install &amp;&amp; npm run dev</code>；核算：<code>npm run verify</code>；构建：<code>npm run build</code>。
      </footer>
    </div>
  );
}
