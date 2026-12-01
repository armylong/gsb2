import { useMemo, useRef, useState } from 'react';
import type { FrameCell, Project, Segment } from '../model/types';
import type { RangeConflict } from '../model/rangeMove';
import type { ClapperWarning } from '../model/clappers';

export const FRAME_WIDTH = 26;
const LABEL_WIDTH = 118;
const RULER_HEIGHT = 30;
const TRACK_HEIGHT = 46;
const CLAPPER_HEIGHT = 34;

export interface Selection {
  type: 'segment' | 'range' | 'clapper';
  segmentId?: string;
  trackId?: string;
  rangeStart?: number;
  rangeEnd?: number;
  clapperId?: string;
}

interface TimelineProps {
  project: Project;
  cells: FrameCell[][];
  warnings: ClapperWarning[];
  frame: number;
  selection: Selection | null;
  ripple: boolean;
  onFrameClick: (frame: number, trackId: string) => void;
  onScrub: (frame: number) => void;
  onSelect: (selection: Selection | null) => void;
  onResize: (segmentId: string, which: 'left' | 'right', newEdge: number, ripple: boolean) => void;
  onRangeMove: (
    trackIds: string[],
    rangeStart: number,
    rangeEnd: number,
    shift: number,
  ) => RangeConflict[];
  onJumpClapper: (frame: number) => void;
}

type DragMode =
  | { kind: 'scrub' }
  | {
      kind: 'track';
      anchorFrame: number;
      anchorTrack: string;
      anchorSegment?: string;
      moved: boolean;
    }
  | { kind: 'resize'; segmentId: string; edge: 'left' | 'right' }
  | null;

export function Timeline(props: TimelineProps) {
  const { project, cells, warnings, frame, selection, ripple } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragMode>(null);
  const [ghost, setGhost] = useState<{ start: number; end: number; shift: number } | null>(null);

  const warningFrameSet = useMemo(() => new Set(warnings.map((w) => w.frame)), [warnings]);
  const puppetTracks = useMemo(() => project.tracks.filter((t) => t.kind === 'puppet'), [project.tracks]);
  const width = project.frameCount * FRAME_WIDTH;

  const frameFromX = (clientX: number): number => {
    const el = scrollRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft - LABEL_WIDTH;
    return Math.min(Math.max(Math.floor(x / FRAME_WIDTH), 0), project.frameCount - 1);
  };

  // 合成事件可能没有可捕获的 pointerId，捕获失败不应中断整次交互
  const safeCapture = (e: React.PointerEvent) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore InvalidStateError
    }
  };

  const handleRulerDown = (e: React.PointerEvent) => {
    safeCapture(e);
    setDrag({ kind: 'scrub' });
    props.onScrub(frameFromX(e.clientX));
  };

  const handleTrackDown = (e: React.PointerEvent, trackId: string) => {
    safeCapture(e);
    const f = frameFromX(e.clientX);
    const cell = cells.find((row) => row[0]?.trackId === trackId)?.[f];
    const edge = detectEdge(e, cell?.segmentId);
    if (edge && cell?.segmentId) {
      props.onSelect({ type: 'segment', segmentId: cell.segmentId, trackId });
      setDrag({ kind: 'resize', segmentId: cell.segmentId, edge });
      return;
    }
    setDrag({
      kind: 'track',
      anchorFrame: f,
      anchorTrack: trackId,
      anchorSegment: cell?.segmentId,
      moved: false,
    });
    props.onFrameClick(f, trackId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const f = frameFromX(e.clientX);

    if (drag.kind === 'scrub') {
      props.onScrub(f);
      return;
    }
    if (drag.kind === 'resize') {
      props.onResize(drag.segmentId, drag.edge, f, ripple);
      return;
    }
    if (drag.kind === 'track') {
      if (f === drag.anchorFrame && !drag.moved) return;
      const lo = Math.min(drag.anchorFrame, f);
      const hi = Math.max(drag.anchorFrame, f) + 1;
      drag.moved = true;
      props.onSelect({
        type: 'range',
        trackId: drag.anchorTrack,
        rangeStart: lo,
        rangeEnd: hi,
      });
      // 相对起点的位移；不能往左拖出草案第 0 帧
      const rawShift = f - drag.anchorFrame;
      const shift = Math.max(rawShift, -lo);
      setGhost({ start: lo, end: hi, shift });
    }
  };

  const handlePointerUp = () => {
    if (drag?.kind === 'track' && drag.moved && ghost) {
      if (ghost.shift !== 0) {
        const trackIds = puppetTracks.map((t) => t.id);
        props.onRangeMove(trackIds, ghost.start, ghost.end, ghost.shift);
      }
    }
    setDrag(null);
    setGhost(null);
  };

  const selectedSeg = selection?.type === 'segment' ? selection.segmentId : undefined;
  const rangeSel = selection?.type === 'range' ? selection : null;

  return (
    <div className="timeline">
      <div className="timeline-scroll" ref={scrollRef}>
        <div className="timeline-inner" style={{ width: LABEL_WIDTH + width }}>
          {/* 帧号尺 */}
          <div
            className="ruler"
            style={{ height: RULER_HEIGHT, paddingLeft: LABEL_WIDTH }}
            onPointerDown={handleRulerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
          >
            {Array.from({ length: project.frameCount }, (_, f) => (
              <div
                key={f}
                className={`ruler-cell ${f % project.fps === 0 ? 'ruler-second' : ''}`}
                style={{ width: FRAME_WIDTH, left: f * FRAME_WIDTH }}
              >
                {f + 1}
              </div>
            ))}
          </div>

          {/* 轨 */}
          {project.tracks.map((track, rowIndex) => {
            const row = cells[rowIndex];
            const segments = project.segments.filter((s) => s.trackId === track.id);
            const top = RULER_HEIGHT + rowIndex * TRACK_HEIGHT;
            const isPuppet = track.kind === 'puppet';
            return (
              <div
                key={track.id}
                className="track-row"
                style={{ top, height: TRACK_HEIGHT, paddingLeft: LABEL_WIDTH }}
                onPointerDown={(e) => handleTrackDown(e, track.id)}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
              >
                <div className="track-label" style={{ width: LABEL_WIDTH }}>
                  {track.name}
                </div>
                {Array.from({ length: project.frameCount }, (_, f) => (
                  <FrameCellView
                    key={f}
                    cell={row[f]}
                    selected={selectedSeg === row[f]?.segmentId}
                    inRange={
                      !!rangeSel &&
                      isPuppet &&
                      f >= (rangeSel.rangeStart ?? 0) &&
                      f < (rangeSel.rangeEnd ?? 0)
                    }
                  />
                ))}
                {segments.map((s) => (
                  <SegmentBlock
                    key={s.id}
                    segment={s}
                    project={project}
                    selected={selectedSeg === s.id}
                  />
                ))}
                {ghost && ghost.shift !== 0 && isPuppet && (
                  <div
                    className="range-ghost"
                    style={{
                      left: (ghost.start + ghost.shift) * FRAME_WIDTH,
                      width: (ghost.end - ghost.start) * FRAME_WIDTH,
                    }}
                  />
                )}
              </div>
            );
          })}

          {/* 拍板轨 */}
          <div
            className="clapper-row"
            style={{
              top: RULER_HEIGHT + project.tracks.length * TRACK_HEIGHT,
              height: CLAPPER_HEIGHT,
              paddingLeft: LABEL_WIDTH,
            }}
          >
            <div className="track-label" style={{ width: LABEL_WIDTH }}>
              拍板（钉帧号）
            </div>
            {project.clappers.map((c) => {
              const warned = warningFrameSet.has(c.frame);
              const selected = selection?.type === 'clapper' && selection.clapperId === c.id;
              return (
                <button
                  key={c.id}
                  className={`clapper-chip ${warned ? 'clapper-warn' : ''} ${selected ? 'clapper-selected' : ''}`}
                  style={{ left: c.frame * FRAME_WIDTH }}
                  title={warned ? `警告：${c.label} 落进了明确留空范围，点击回跳` : c.label}
                  onClick={() => {
                    props.onSelect({ type: 'clapper', clapperId: c.id });
                    props.onJumpClapper(c.frame);
                  }}
                >
                  🎬{c.frame + 1}
                </button>
              );
            })}
          </div>

          {/* 播放头 */}
          <div className="playhead" style={{ left: LABEL_WIDTH + frame * FRAME_WIDTH }}>
            <div className="playhead-grip" onPointerDown={handleRulerDown} />
            <div className="playhead-line" />
          </div>
        </div>
      </div>
    </div>
  );

  function detectEdge(
    e: React.PointerEvent,
    segmentId?: string,
  ): 'left' | 'right' | null {
    if (!segmentId) return null;
    const seg = project.segments.find((s) => s.id === segmentId);
    if (!seg) return null;
    const el = scrollRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left + el.scrollLeft - LABEL_WIDTH;
    const localX = x - seg.start * FRAME_WIDTH;
    const segWidth = (seg.end - seg.start) * FRAME_WIDTH;
    if (localX <= 6) return 'left';
    if (localX >= segWidth - 6) return 'right';
    return null;
  }
}

function FrameCellView({
  cell,
  selected,
  inRange,
}: {
  cell: FrameCell;
  selected: boolean;
  inRange: boolean;
}) {
  const classes = ['cell', `cell-${cell.kind}`];
  if (cell.held) classes.push('cell-held');
  if (selected) classes.push('cell-selected');
  if (inRange) classes.push('cell-inrange');
  return (
    <div
      className={classes.join(' ')}
      style={{ width: FRAME_WIDTH, left: cell.frame * FRAME_WIDTH }}
    />
  );
}

function SegmentBlock({
  segment,
  project,
  selected,
}: {
  segment: Segment;
  project: Project;
  selected: boolean;
}) {
  const drawing = segment.drawingId
    ? project.drawings.find((d) => d.id === segment.drawingId)
    : undefined;
  const segWidth = (segment.end - segment.start) * FRAME_WIDTH;
  return (
    <div
      className={`segment-block ${segment.drawingId === null ? 'segment-empty' : ''} ${selected ? 'segment-selected' : ''}`}
      style={{ left: segment.start * FRAME_WIDTH, width: segWidth }}
      title={
        segment.drawingId === null
          ? `明确留空 第 ${segment.start + 1}–${segment.end} 帧`
          : `${drawing?.name ?? segment.drawingId}（第 ${segment.start + 1}–${segment.end} 帧）${segment.note ? `\n备注：${segment.note}` : ''}`
      }
    >
      <span className="segment-handle segment-handle-l" />
      <span className="segment-label">
        {segment.drawingId === null ? '留空' : drawing?.name ?? '?'}
      </span>
      <span className="segment-handle segment-handle-r" />
    </div>
  );
}
