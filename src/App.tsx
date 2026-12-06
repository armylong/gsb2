import { useEffect, useMemo, useRef } from 'react';
import { useAppState } from './state/state.ts';
import { Keypad } from './components/Keypad.tsx';
import { MatrixDiagram, DiagramPath } from './components/MatrixDiagram.tsx';
import { TimelineControls } from './components/TimelineControls.tsx';
import { ComponentPanel } from './components/ComponentPanel.tsx';
import { ReadoutPanel } from './components/ReadoutPanel.tsx';
import { PresetPanel } from './components/PresetPanel.tsx';
import { SnapshotPanel } from './components/SnapshotPanel.tsx';
import { findPath } from './model/matrix.ts';
import {
  microToEntryCell,
  entryCellToMicro,
  totalMicroSteps,
  currentScanSeq,
} from './model/timeline.ts';
import type { ComponentType } from './model/types.ts';
import { parseKeyId } from './model/types.ts';
import { PRESETS } from './model/presets.ts';

const COMPONENT_CYCLE: ComponentType[] = ['none', 'diode-r2c', 'diode-c2r'];

export default function App() {
  const { state, dispatch, view } = useAppState();
  const { timeline } = view;
  const entry = timeline.entries[view.entryIndex] ?? timeline.entries[0];

  const activePresetId = useMemo(() => {
    const match = PRESETS.find(
      (p) =>
        p.config.components.global === state.config.components.global &&
        JSON.stringify(p.config.components.overrides) === JSON.stringify(state.config.components.overrides) &&
        JSON.stringify(p.events) === JSON.stringify(state.events),
    );
    return match?.id ?? null;
  }, [state.config, state.events]);

  // 当前格点视图下正在扫的行 / 读的列
  const { activeRow, activeCol } = useMemo(() => {
    if (entry.kind !== 'scan' || view.cellCursor < 0) return { activeRow: null, activeCol: null };
    return {
      activeRow: view.activeCell?.r ?? null,
      activeCol: view.activeCell?.c ?? null,
    };
  }, [entry, view.cellCursor, view.activeCell]);

  // 选中键的连通路径（只用当前按住集合，纯函数计算，时间轴任意位置都可追）
  const path: DiagramPath | null = useMemo(() => {
    if (!state.selectedKey) return null;
    const p = parseKeyId(state.selectedKey);
    if (!p) return null;
    return findPath(state.config.dims, state.config.components, entry.pressed, p.r, p.c);
  }, [state.selectedKey, state.config, entry.pressed]);

  const selectedView = view.keys.find((k) => k.id === state.selectedKey);

  // 自动播放：每次 tick 前进一个微步骤，到末尾自动暂停。位置仍由纯时间轴换算，保证可复现
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!state.playing) return;
    const total = totalMicroSteps(timeline);
    const tick = () => {
      const cur = entryCellToMicro(timeline, view.entryIndex, view.cellCursor);
      if (cur >= total - 1) {
        dispatch({ type: 'set-playing', playing: false });
        return;
      }
      const next = microToEntryCell(timeline, cur + 1);
      dispatch({ type: 'set-entry', ...next });
    };
    timerRef.current = window.setInterval(tick, 800 / state.speed);
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, [state.playing, state.speed, timeline, view.entryIndex, view.cellCursor, dispatch]);

  const gotoMicro = (micro: number) => {
    dispatch({ type: 'set-entry', ...microToEntryCell(timeline, micro) });
  };
  const gotoScan = (scanSeq: number) => {
    dispatch({ type: 'set-entry', entryIndex: scanSeq * 2, cellCursor: -1 });
  };
  const gotoEvent = (eventSeq: number) => {
    dispatch({ type: 'set-entry', entryIndex: eventSeq * 2 + 1, cellCursor: -1 });
  };

  const cycleKeyComponent = (id: string) => {
    const cur = view.keys.find((k) => k.id === id)?.component ?? 'none';
    const next = COMPONENT_CYCLE[(COMPONENT_CYCLE.indexOf(cur) + 1) % COMPONENT_CYCLE.length];
    dispatch({ type: 'set-key-component', keyIdValue: id, component: next });
    dispatch({ type: 'select-key', keyIdValue: id });
  };

  return (
    <div className="app">
      <header className="app-header">
        <h1>键盘矩阵扫描模拟器</h1>
        <p>
          控制器逐行输出驱动信号、逐列读取电平。多键同按时电流可能绕路，让没按的键也被读到（ghost，多读）；
          二极管方向装反则会切断真实通路（漏读）。本页所有键位、接线和读数均为页面模拟，不接任何电路。
        </p>
      </header>

      {state.importErrors && (
        <div className="banner" role="alert">
          <strong>导入提示（{state.importErrors.length} 条）：</strong>
          <ul>{state.importErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          <button type="button" className="btn" onClick={() => dispatch({ type: 'dismiss-errors' })}>知道了</button>
        </div>
      )}

      <main className="layout">
        <section className="col col-left">
          <Keypad
            keys={view.keys}
            cols={state.config.dims.cols}
            selectedKey={state.selectedKey}
            onToggle={(id) => dispatch({ type: 'toggle-key', keyIdValue: id })}
            onSelect={(id) => dispatch({ type: 'select-key', keyIdValue: id })}
          />
          <ComponentPanel
            components={state.config.components}
            selectedKey={state.selectedKey}
            onGlobal={(c) => dispatch({ type: 'set-global', component: c })}
            onKeyComponent={(id, c) => dispatch({ type: 'set-key-component', keyIdValue: id, component: c })}
            onReset={() => dispatch({ type: 'reset-overrides' })}
          />
          <PresetPanel
            config={state.config}
            events={state.events}
            activePresetId={activePresetId}
            onLoad={(preset) => dispatch({ type: 'load-preset', preset })}
            onImport={(config, events, errors) => dispatch({ type: 'import', config, events, errors })}
            onUndo={() => dispatch({ type: 'undo-event' })}
            onClear={() => dispatch({ type: 'clear-events' })}
          />
        </section>

        <section className="col col-center">
          <MatrixDiagram
            dims={state.config.dims}
            components={state.config.components}
            pressed={entry.pressed}
            readSet={view.readSet}
            activeRow={activeRow}
            activeCol={activeCol}
            selectedKey={state.selectedKey}
            path={path}
            onSelectKey={(id) => dispatch({ type: 'select-key', keyIdValue: id })}
            onCycleKeyComponent={cycleKeyComponent}
          />
          <ReadoutPanel
            selectedKey={state.selectedKey}
            selectedView={selectedView}
            path={path}
            activeRow={activeRow}
            activeCol={activeCol}
            summary={view.summary}
            scanSeq={currentScanSeq(view.entryIndex)}
          />
        </section>

        <section className="col col-right">
          <TimelineControls
            timeline={timeline}
            entryIndex={view.entryIndex}
            cellCursor={view.cellCursor}
            playing={state.playing}
            speed={state.speed}
            onMicro={gotoMicro}
            onTogglePlay={() => dispatch({ type: 'set-playing', playing: !state.playing })}
            onSpeed={(s) => dispatch({ type: 'set-speed', speed: s })}
            onGotoScan={gotoScan}
            onGotoEvent={gotoEvent}
          />
          <SnapshotPanel
            config={state.config}
            events={state.events}
            snapshots={state.snapshots}
            onSave={(slot, label) => dispatch({ type: 'save-snapshot', slot, label })}
            onClear={(slot) => dispatch({ type: 'clear-snapshot', slot })}
          />
        </section>
      </main>

      <footer className="app-footer">
        当前步骤 {view.entryIndex + 1}/{timeline.entries.length}（{entry.label}）
        ｜按住 {entry.pressed.size} 键，读到 {view.readSet.size} 键
        {view.cellCursor >= 0 && entry.kind === 'scan' ? `（本遍已扫 ${view.cellCursor + 1}/${view.totalCells} 格）` : ''}
      </footer>
    </div>
  );
}
