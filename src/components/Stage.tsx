import type { FrameCell, Project, Track } from '../model/types';
import { PaperFigure } from './PaperFigure';

interface StageProps {
  project: Project;
  frame: number;
  cellsAtFrame: FrameCell[];
}

const TRACK_COLOR: Record<string, string> = {
  drawing: '#3d7a4f',
  empty: '#b06a2c',
  unassigned: '#8a8a8a',
};

const STATUS_TEXT: Record<string, string> = {
  drawing: '在用',
  empty: '明确留空',
  unassigned: '未排',
};

/** 预览台：给出当前帧各条轨真正在用的画，并区分延用与留空 */
export function Stage({ project, frame, cellsAtFrame }: StageProps) {
  const clappersHere = project.clappers.filter((c) => c.frame === frame);

  return (
    <div className="stage">
      <div className="stage-header">
        <span className="stage-title">镜头预览</span>
        <span className="stage-frame">
          第 <b>{frame + 1}</b> 帧 / 共 {project.frameCount} 帧 ·{' '}
          {(frame / project.fps).toFixed(2)} 秒
        </span>
      </div>

      <div className="stage-canvas-wrap">
        <svg viewBox="0 0 480 270" className="stage-canvas">
          {project.tracks.map((track) => {
            const cell = cellsAtFrame.find((c) => c.trackId === track.id);
            // 纸偶 200×232 的脚底中心对准轨道锚点；背景轨直接铺满
            const tx = track.anchorX * 480 - 100 * track.scale;
            const ty = track.anchorY * 270 - 232 * track.scale;
            return (
              <g key={track.id} transform={`translate(${tx} ${ty}) scale(${track.scale})`}>
                <StageFigure project={project} track={track} cell={cell} />
              </g>
            );
          })}
        </svg>

        {clappersHere.length > 0 && (
          <div className="stage-clapper">
            🎬 {clappersHere.map((c) => c.label).join(' / ')}
          </div>
        )}
      </div>

      <div className="stage-legend">
        {project.tracks.map((track) => {
          const cell = cellsAtFrame.find((c) => c.trackId === track.id);
          const drawing = cell?.drawingId
            ? project.drawings.find((d) => d.id === cell.drawingId)
            : undefined;
          return (
            <div key={track.id} className="legend-row">
              <span className="legend-name">{track.name}</span>
              <span
                className="legend-badge"
                style={{ borderColor: TRACK_COLOR[cell?.kind ?? 'unassigned'] }}
              >
                {STATUS_TEXT[cell?.kind ?? 'unassigned']}
                {cell?.kind === 'drawing' && cell.held && '（延用上一张）'}
              </span>
              <span className="legend-drawing">{drawing ? drawing.name : '—'}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StageFigure({
  project,
  track,
  cell,
}: {
  project: Project;
  track: Track;
  cell?: FrameCell;
}) {
  if (track.kind === 'background') {
    return <PaperFigure track={track} present />;
  }
  const drawing = cell?.drawingId
    ? project.drawings.find((d) => d.id === cell.drawingId)
    : undefined;
  return (
    <PaperFigure
      track={track}
      pose={drawing?.pose}
      present={cell?.kind === 'drawing'}
    />
  );
}
