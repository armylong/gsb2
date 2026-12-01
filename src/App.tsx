import { useEffect, useMemo, useState } from 'react';
import { useExposure } from './hooks/useExposure';
import { usePlayback } from './hooks/usePlayback';
import { buildCells, resizeSegment, splitSegment } from './model/timeline';
import { rangeMove, type RangeConflict } from './model/rangeMove';
import { clapperWarnings } from './model/clappers';
import { createSampleProject } from './model/sample';
import { clearSavedProject } from './model/persistence';
import { Stage } from './components/Stage';
import { Timeline, type Selection } from './components/Timeline';
import { Inspector } from './components/Inspector';
import { ConflictDialog } from './components/ConflictDialog';
import { ExportDialog } from './components/ExportDialog';
import { PlaybackBar } from './components/PlaybackBar';

interface PendingMove {
  trackIds: string[];
  rangeStart: number;
  rangeEnd: number;
  shift: number;
  conflicts: RangeConflict[];
}

export default function App() {
  const { project, commit, patch, undo, redo, replace, canUndo, canRedo } = useExposure();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [ripple, setRipple] = useState(false);
  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null);
  const [showExport, setShowExport] = useState(false);
  const [loopStart, setLoopStart] = useState(0);
  const [loopTimes, setLoopTimes] = useState(2);

  const cells = useMemo(() => buildCells(project), [project]);
  const warnings = useMemo(() => clapperWarnings(project), [project]);

  // 重新打开时恢复最近编辑到哪帧
  const [restored, setRestored] = useState(false);
  const playback = usePlayback({
    frameCount: project.frameCount,
    fps: project.fps,
    loopStart,
    loopTimes,
    onFrame: () => undefined,
  });
  useEffect(() => {
    if (!restored) {
      playback.seek(project.lastFrame);
      setLoopStart(project.lastFrame);
      setRestored(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const frame = playback.frame;

  // lastFrame 跟随播放头 / 点帧；这是高频变化，只落盘不进撤销栈
  useEffect(() => {
    if (project.lastFrame !== frame) {
      patch({ ...project, lastFrame: frame });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame]);

  const cellsAtFrame = useMemo(
    () => cells.map((row) => row[frame]).filter(Boolean),
    [cells, frame],
  );

  // 快捷键：Ctrl/Cmd+Z 撤销，Shift+Ctrl/Cmd+Z 或 Ctrl+Y 重做
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  const handleFrameClick = (f: number, trackId: string) => {
    playback.seek(f);
    const seg = project.segments.find(
      (s) => s.trackId === trackId && s.start <= f && f < s.end,
    );
    if (seg) {
      setSelection({ type: 'segment', segmentId: seg.id, trackId });
    } else {
      setSelection(null);
    }
  };

  const handleResize = (
    segmentId: string,
    edge: 'left' | 'right',
    edgeFrame: number,
    useRipple: boolean,
  ) => {
    const newEdge = edge === 'left' ? edgeFrame : edgeFrame + 1;
    const next = resizeSegment(project, segmentId, edge, newEdge, useRipple);
    if (next !== project) commit(next);
  };

  const handleSplit = () => {
    if (selection?.type !== 'segment' || !selection.segmentId) return;
    const seg = project.segments.find((s) => s.id === selection.segmentId);
    if (!seg) return;
    // 在当前帧拆；当前帧不在段内部时退化为段中点
    const at =
      seg.start < frame && frame < seg.end
        ? frame
        : Math.min(seg.end - 1, Math.max(seg.start + 1, Math.floor((seg.start + seg.end) / 2)));
    const next = splitSegment(project, seg.id, at);
    if (next !== project) {
      commit(next);
      setSelection({ type: 'segment', segmentId: seg.id, trackId: seg.trackId });
    }
  };

  const handleRangeMove = (
    trackIds: string[],
    rangeStart: number,
    rangeEnd: number,
    shift: number,
  ): RangeConflict[] => {
    // 只有两条纸偶轨参与整体移动，背景轨不参与
    const puppetIds = trackIds.filter((id) =>
      project.tracks.some((t) => t.id === id && t.kind === 'puppet'),
    );
    if (puppetIds.length === 0) return [];
    const check = rangeMove(project, puppetIds, rangeStart, rangeEnd, shift, 'check');
    if (check.conflicts.length > 0) {
      // 先看冲突：弹确认，不改动表
      setPendingMove({ trackIds, rangeStart, rangeEnd, shift, conflicts: check.conflicts });
      return check.conflicts;
    }
    if (check.project) {
      commit(check.project);
      setSelection(null);
    }
    return [];
  };

  const confirmOverwrite = () => {
    if (!pendingMove) return;
    const res = rangeMove(
      project,
      pendingMove.trackIds,
      pendingMove.rangeStart,
      pendingMove.rangeEnd,
      pendingMove.shift,
      'overwrite',
    );
    if (res.project) {
      commit(res.project);
      setSelection(null);
    }
    setPendingMove(null);
  };

  const resetSample = () => {
    if (!window.confirm('恢复内置草案镜头？当前编辑会被替换（本机存档也会清掉）。')) return;
    clearSavedProject();
    const fresh = createSampleProject();
    replace(fresh);
    playback.seek(0);
    setSelection(null);
    setRestored(true);
  };

  const setFps = (fps: number) => commit({ ...project, fps });

  return (
    <div className="app">
      <header className="toolbar">
        <div className="toolbar-title">
          <span className="logo">✂️</span>
          <input
            className="project-name"
            value={project.name}
            onChange={(e) => commit({ ...project, name: e.target.value })}
          />
        </div>
        <div className="toolbar-actions">
          <button className="btn" onClick={undo} disabled={!canUndo}>↶ 撤销</button>
          <button className="btn" onClick={redo} disabled={!canRedo}>↷ 重做</button>
          <button className="btn" onClick={handleSplit} disabled={selection?.type !== 'segment'}>
            拆分选段
          </button>
          <label className={`ripple-toggle ${ripple ? 'ripple-on' : ''}`}>
            <input type="checkbox" checked={ripple} onChange={(e) => setRipple(e.target.checked)} />
            后移模式（推开后面的段）
          </label>
          <button className="btn" onClick={() => setShowExport(true)}>导出逐帧清单</button>
          <button className="btn btn-ghost" onClick={resetSample}>恢复草案</button>
        </div>
      </header>

      <PlaybackBar
        fps={project.fps}
        frameCount={project.frameCount}
        frame={frame}
        playing={playback.playing}
        loopStart={loopStart}
        loopTimes={loopTimes}
        loopsLeft={playback.loopsLeft}
        onFpsChange={setFps}
        onLoopStartChange={(f) => {
          setLoopStart(f);
          playback.seek(f);
        }}
        onLoopTimesChange={setLoopTimes}
        onPlay={() => playback.play(loopStart)}
        onStop={playback.stop}
      />

      <main className="main-layout">
        <div className="center-pane">
          <Stage project={project} frame={frame} cellsAtFrame={cellsAtFrame} />
          <Timeline
            project={project}
            cells={cells}
            warnings={warnings}
            frame={frame}
            selection={selection}
            ripple={ripple}
            onFrameClick={handleFrameClick}
            onScrub={(f) => playback.seek(f)}
            onSelect={setSelection}
            onResize={handleResize}
            onRangeMove={handleRangeMove}
            onJumpClapper={(f) => playback.seek(f)}
          />
        </div>
        <Inspector
          project={project}
          selection={selection}
          warnings={warnings}
          onCommit={commit}
          onJump={(f) => playback.seek(f)}
        />
      </main>

      {pendingMove && (
        <ConflictDialog
          project={project}
          conflicts={pendingMove.conflicts}
          onCancel={() => setPendingMove(null)}
          onOverwrite={confirmOverwrite}
        />
      )}
      {showExport && <ExportDialog project={project} onClose={() => setShowExport(false)} />}
    </div>
  );
}
