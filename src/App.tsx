import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Vec } from './types';
import { createSampleRoutine } from './model/sample';
import { buildTimeline } from './model/timeline';
import {
  addWaypoint,
  historyReducer,
  initHistory,
  removeWaypoint,
  setEntry,
  setExit,
  setFormationPosition,
  setOverridePosition,
  clearOverridePosition,
  setSwap,
  setThreshold,
  removeEntry,
  removeExit,
  updateWaypoint,
} from './model/edit';
import { uid } from './model/geometry';
import { StageView, type StageMode } from './components/StageView';
import { PlaybackControls } from './components/PlaybackControls';
import { BeatTable } from './components/BeatTable';
import { InfoPanel } from './components/InfoPanel';
import { EditPanel } from './components/EditPanel';
import { PassPanel } from './components/PassPanel';
import { ExportPanel } from './components/ExportPanel';

const STORAGE_KEY = 'dance-formation-check-v1';

function loadInitial() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as ReturnType<typeof createSampleRoutine>;
  } catch {
    /* ignore */
  }
  return createSampleRoutine();
}

type Tab = 'info' | 'edit' | 'pass' | 'export';

export default function App() {
  const [history, dispatch] = useReducer(historyReducer, undefined, () => initHistory(loadInitial()));
  const routine = history.present;
  const timeline = useMemo(() => buildTimeline(routine), [routine]);

  const [globalBeat, setGlobalBeat] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(60);
  const [onlyFour, setOnlyFour] = useState(false);
  const [mirrored, setMirrored] = useState(false);
  const [selectedDancerId, setSelectedDancerId] = useState<string | null>(null);
  const [mode, setMode] = useState<StageMode>('play');
  const [editingFormationId, setEditingFormationId] = useState<string | null>(null);
  const [editingSegmentId, setEditingSegmentId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('info');
  const [passId, setPassId] = useState(routine.passes[0].id);
  const timerRef = useRef<number | null>(null);

  // 持久化
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(routine));
    } catch {
      /* ignore */
    }
  }, [routine]);

  const totalBeats = timeline.frames.length;
  useEffect(() => {
    if (globalBeat > totalBeats) setGlobalBeat(totalBeats);
  }, [totalBeats, globalBeat]);

  const frame = timeline.frames.find((f) => f.globalBeat === globalBeat) ?? null;
  // 遍次页编辑的是"选中的遍",播放头移动不会把编辑对象偷偷切走
  const selectedPass = routine.passes.find((p) => p.id === passId) ?? routine.passes[0];
  const currentPassId = selectedPass.id;
  const conflictsAtFrame = useMemo(
    () => timeline.conflicts.filter((c) => c.globalBeat === globalBeat),
    [timeline, globalBeat],
  );

  // 四拍模式:每拍仍走,但只落在每个"4 拍小节"的首拍(1,5,9...)
  const isFourVisible = (beat: number) => !onlyFour || (beat - 1) % 4 === 0;

  const seek = (beat: number) => {
    const clamped = Math.max(1, Math.min(totalBeats, beat));
    setGlobalBeat(clamped);
  };

  const step = (delta: number) => {
    setPlaying(false);
    if (onlyFour) {
      let next = globalBeat + delta * 4;
      next = Math.max(1, Math.min(totalBeats, next));
      seek(next);
    } else {
      seek(globalBeat + delta);
    }
  };

  // 播放循环
  useEffect(() => {
    if (!playing || mode !== 'play') return;
    const interval = 60000 / speed;
    timerRef.current = window.setInterval(() => {
      setGlobalBeat((b) => {
        if (b >= totalBeats) {
          setPlaying(false);
          return b;
        }
        let next = b + 1;
        if (onlyFour) {
          // 跳到下一个小节首拍
          next = b + (4 - ((b - 1) % 4));
          if (next > totalBeats) next = totalBeats;
        }
        return next;
      });
    }, interval);
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, [playing, speed, onlyFour, totalBeats, mode]);

  // 键盘:空格播放/暂停,方向逐拍,Ctrl+Z 撤回
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (mode === 'play') setPlaying((v) => !v);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        step(1);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        step(-1);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [globalBeat, onlyFour, mode, speed, totalBeats]);

  // ---------- 编辑回调 ----------

  const handleModeChange = (next: StageMode, formationId?: string | null, segmentId?: string | null) => {
    setPlaying(false); // 暂停后改站点,仍停在当前拍(globalBeat 不变)
    setMode(next);
    setEditingFormationId(formationId ?? null);
    setEditingSegmentId(segmentId ?? null);
  };

  const handleDragDancer = (dancerId: string, pos: Vec, ended: boolean) => {
    if (mode === 'edit-formation' && editingFormationId) {
      dispatch({
        type: ended ? 'push' : 'replace',
        updater: (r) => setFormationPosition(r, editingFormationId, dancerId, pos),
      });
    } else if (mode === 'play') {
      setSelectedDancerId(dancerId);
    }
  };

  const handleDragWaypoint = (waypointId: string, pos: Vec, ended: boolean) => {
    if (mode !== 'edit-waypoint' || !editingSegmentId) return;
    dispatch({
      type: ended ? 'push' : 'replace',
      updater: (r) => updateWaypoint(r, editingSegmentId, waypointId, pos),
    });
  };

  const handleStageClick = (pos: Vec) => {
    if (mode !== 'edit-waypoint' || !editingSegmentId) return;
    const seg = routine.segments.find((s) => s.id === editingSegmentId)!;
    const dancerId = selectedDancerId ?? routine.dancers[0].id;
    // 中途站默认落在段中拍,可在下方列表改拍
    const atBeat = Math.max(1, Math.min(seg.beats - 1, Math.round(seg.beats / 2)));
    dispatch({
      type: 'push',
      updater: (r) =>
        addWaypoint(r, editingSegmentId, { id: uid('W'), dancerId, atBeat, pos }),
    });
    setSelectedDancerId(dancerId);
  };

  const locateConflict = (beat: number, segmentId: string) => {
    seek(beat);
    const seg = routine.segments.find((s) => s.id === segmentId);
    if (seg) {
      // 冲突属于某段移动:打开编辑页并进入该段的中途站编辑,直接可改
      setTab('edit');
      handleModeChange('edit-waypoint', null, segmentId);
    } else {
      handleModeChange('play');
    }
  };

  const resetAll = () => {
    if (confirm('恢复内置示例?当前所有改动会丢失。')) {
      dispatch({ type: 'reset', routine: createSampleRoutine() });
      setGlobalBeat(1);
      setMode('play');
    }
  };

  const passPanelHandlers = {
    onSetOverride: (pid: string, formationId: string, dancerId: string, pos: Vec) =>
      dispatch({ type: 'push', updater: (r) => setOverridePosition(r, pid, formationId, dancerId, pos) }),
    onClearOverride: (pid: string, formationId: string, dancerId: string) =>
      dispatch({ type: 'push', updater: (r) => clearOverridePosition(r, pid, formationId, dancerId) }),
    onSetSwap: (pid: string, formationId: string, pair: [string, string] | null) =>
      dispatch({ type: 'push', updater: (r) => setSwap(r, pid, formationId, pair) }),
    onSetExit: (pid: string, exit: Parameters<typeof setExit>[2]) =>
      dispatch({ type: 'push', updater: (r) => setExit(r, pid, exit) }),
    onRemoveExit: (pid: string, segmentId: string, dancerId: string) =>
      dispatch({ type: 'push', updater: (r) => removeExit(r, pid, segmentId, dancerId) }),
    onSetEntry: (pid: string, entry: Parameters<typeof setEntry>[2]) =>
      dispatch({ type: 'push', updater: (r) => setEntry(r, pid, entry) }),
    onRemoveEntry: (pid: string, segmentId: string, dancerId: string) =>
      dispatch({ type: 'push', updater: (r) => removeEntry(r, pid, segmentId, dancerId) }),
  };

  return (
    <div className="app">
      <div className="topbar">
        <h1>队形核对</h1>
        <PlaybackControls
          globalBeat={globalBeat}
          totalBeats={totalBeats}
          frameLabel={frame?.label ?? ''}
          playing={playing}
          onlyFour={onlyFour}
          speed={speed}
          onPlayPause={() => (mode === 'play' ? setPlaying((v) => !v) : handleModeChange('play'))}
          onPrev={() => step(-1)}
          onNext={() => step(1)}
          onFirst={() => seek(1)}
          onLast={() => seek(totalBeats)}
          onSeek={seek}
          onToggleFour={setOnlyFour}
          onSpeed={setSpeed}
          onUndo={() => dispatch({ type: 'undo' })}
          onRedo={() => dispatch({ type: 'redo' })}
          canUndo={history.past.length > 0}
          canRedo={history.future.length > 0}
          onReset={resetAll}
        />
        <div className="group">
          <label>
            <input type="checkbox" checked={mirrored} onChange={(e) => setMirrored(e.target.checked)} />
            镜像观看(后台方向)
          </label>
        </div>
      </div>

      <div className="stage-col">
        <StageView
          routine={routine}
          timeline={timeline}
          frame={mode === 'play' ? frame : null}
          mode={mode}
          editingFormationId={editingFormationId}
          editingSegmentId={editingSegmentId}
          passId={currentPassId}
          mirrored={mirrored}
          selectedDancerId={selectedDancerId}
          conflictsAtFrame={mode === 'play' ? conflictsAtFrame : []}
          onSelectDancer={setSelectedDancerId}
          onStageClick={handleStageClick}
          onDragDancer={handleDragDancer}
          onDragWaypoint={handleDragWaypoint}
        />
        <BeatTable routine={routine} timeline={timeline} currentGlobalBeat={globalBeat} onSeek={(b) => { setPlaying(false); seek(b); }} />
        <div className="small muted" style={{ padding: '0 6px' }}>
          快捷键:<span className="kbd">空格</span> 播放/暂停 ·
          <span className="kbd">←</span><span className="kbd">→</span> 逐拍(四拍模式下跳小节) ·
          <span className="kbd">Ctrl/⌘+Z</span> 撤回 · <span className="kbd">Ctrl/⌘+Shift+Z</span> 重做。
          坐标:+x 舞台左、-x 舞台右、+y 台后、-y 台口,镜像只改观看方向。
        </div>
      </div>

      <div className="side-col">
        <div className="tabs">
          <button className={tab === 'info' ? 'active' : ''} onClick={() => setTab('info')}>核对</button>
          <button className={tab === 'edit' ? 'active' : ''} onClick={() => setTab('edit')}>队形/中途站</button>
          <button className={tab === 'pass' ? 'active' : ''} onClick={() => setTab('pass')}>遍次与进出场</button>
          <button className={tab === 'export' ? 'active' : ''} onClick={() => setTab('export')}>导出</button>
        </div>
        <div className="tab-body">
          {tab === 'info' && (
            <InfoPanel
              routine={routine}
              timeline={timeline}
              frame={frame}
              selectedDancerId={selectedDancerId}
              onSelectDancer={setSelectedDancerId}
              onLocateConflict={locateConflict}
            />
          )}
          {tab === 'edit' && (
            <EditPanel
              routine={routine}
              mode={mode}
              editingFormationId={editingFormationId}
              editingSegmentId={editingSegmentId}
              onModeChange={handleModeChange}
              onThreshold={(v) => dispatch({ type: 'push', updater: (r) => setThreshold(r, v) })}
              onRemoveWaypoint={(segmentId, waypointId) =>
                dispatch({ type: 'push', updater: (r) => removeWaypoint(r, segmentId, waypointId) })
              }
              onWaypointBeat={(segmentId, waypointId, beat) =>
                dispatch({
                  type: 'push',
                  updater: (r) => ({
                    ...r,
                    segments: r.segments.map((s) =>
                      s.id === segmentId
                        ? {
                            ...s,
                            waypoints: s.waypoints.map((w) =>
                              w.id === waypointId
                                ? { ...w, atBeat: Math.max(1, Math.min(s.beats - 1, beat)) }
                                : w,
                            ),
                          }
                        : s,
                    ),
                  }),
                })
              }
            />
          )}
          {tab === 'pass' && <PassPanel routine={routine} passId={currentPassId} onPassChange={setPassId} {...passPanelHandlers} />}
          {tab === 'export' && <ExportPanel routine={routine} timeline={timeline} />}
        </div>
      </div>
    </div>
  );
}
