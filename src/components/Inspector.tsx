import type { Project } from '../model/types';
import type { Selection } from './Timeline';
import type { ClapperWarning } from '../model/clappers';
import { uid } from '../model/id';

interface InspectorProps {
  project: Project;
  selection: Selection | null;
  warnings: ClapperWarning[];
  onCommit: (next: Project) => void;
  onJump: (frame: number) => void;
}

/** 右侧面板：选中段的画 / 备注，拍板管理，以及落进留空区的拍板警告 */
export function Inspector({ project, selection, warnings, onCommit, onJump }: InspectorProps) {
  const segment =
    selection?.type === 'segment' && selection.segmentId
      ? project.segments.find((s) => s.id === selection.segmentId)
      : undefined;

  const track = segment ? project.tracks.find((t) => t.id === segment.trackId) : undefined;
  const usableDrawings = project.drawings.filter((d) =>
    track?.kind === 'background' ? !d.pose : !!d.pose,
  );

  const addClapper = (frame: number) => {
    const label = window.prompt('拍板提示内容（钉在帧号上，移动段不会带走它）', `第 ${frame + 1} 帧提示`);
    if (label === null) return;
    onCommit({
      ...project,
      clappers: [...project.clappers, { id: uid('clap'), frame, label: label || `第 ${frame + 1} 帧` }],
    });
  };

  return (
    <aside className="inspector">
      <section className="inspector-card">
        <h3>曝光段</h3>
        {segment ? (
          <SegmentEditor
            key={segment.id}
            project={project}
            segmentId={segment.id}
            drawings={usableDrawings}
            onCommit={onCommit}
          />
        ) : selection?.type === 'range' ? (
          <p className="hint">
            已选两条纸偶轨第 {selection.rangeStart! + 1}–{selection.rangeEnd} 帧。
            在时间线上左右拖动可整体移动；目标位置被占时会先报冲突。
          </p>
        ) : (
          <p className="hint">点时间线上的段查看画与备注；在纸偶轨上按住拖动可框选双轨区间。</p>
        )}
      </section>

      <section className="inspector-card">
        <h3>
          拍板提示
          <button className="btn btn-small" onClick={() => addClapper(project.lastFrame)}>
            + 在第 {project.lastFrame + 1} 帧加
          </button>
        </h3>
        <ul className="clapper-list">
          {project.clappers.map((c) => (
            <li key={c.id} className={warnings.some((w) => w.clapperId === c.id) ? 'warn-item' : ''}>
              <button className="link-btn" onClick={() => onJump(c.frame)}>
                第 {c.frame + 1} 帧
              </button>
              <span className="clapper-label">{c.label}</span>
              <button
                className="btn btn-small btn-ghost"
                onClick={() =>
                  onCommit({ ...project, clappers: project.clappers.filter((x) => x.id !== c.id) })
                }
              >
                删
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="inspector-card">
        <h3>留空区警告</h3>
        {warnings.length === 0 ? (
          <p className="hint">没有拍板落进明确留空范围。</p>
        ) : (
          <ul className="clapper-list">
            {warnings.map((w) => (
              <li key={w.clapperId} className="warn-item">
                <button className="link-btn warn-link" onClick={() => onJump(w.frame)}>
                  第 {w.frame + 1} 帧
                </button>
                <span className="clapper-label">
                  {w.label}
                  {w.outOfRange
                    ? '（帧号超出草案范围）'
                    : `（落在 ${w.emptyTracks
                        .map((id) => project.tracks.find((t) => t.id === id)?.name ?? id)
                        .join('、')} 的留空段）`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}

function SegmentEditor({
  project,
  segmentId,
  drawings,
  onCommit,
}: {
  project: Project;
  segmentId: string;
  drawings: Project['drawings'];
  onCommit: (next: Project) => void;
}) {
  const segment = project.segments.find((s) => s.id === segmentId)!;
  const track = project.tracks.find((t) => t.id === segment.trackId)!;

  return (
    <div className="segment-editor">
      <div className="meta-line">
        {track.name} · 第 {segment.start + 1}–{segment.end} 帧（共 {segment.end - segment.start} 帧）
      </div>

      <label className="field-label">用哪张画</label>
      <div className="drawing-grid">
        {drawings.map((d) => (
          <button
            key={d.id}
            className={`drawing-chip ${segment.drawingId === d.id ? 'drawing-chip-active' : ''}`}
            onClick={() =>
              onCommit({
                ...project,
                segments: project.segments.map((s) =>
                  s.id === segmentId ? { ...s, drawingId: d.id } : s,
                ),
              })
            }
          >
            {d.name}
          </button>
        ))}
        <button
          className={`drawing-chip drawing-empty ${segment.drawingId === null ? 'drawing-chip-active' : ''}`}
          onClick={() =>
            onCommit({
              ...project,
              segments: project.segments.map((s) =>
                s.id === segmentId
                  ? { ...s, drawingId: null, note: undefined }
                  : s,
              ),
            })
          }
        >
          明确留空
        </button>
      </div>

      <label className="field-label">拍摄备注（跟着这张画走，段被推开时一起搬）</label>
      <textarea
        className="note-input"
        rows={3}
        disabled={segment.drawingId === null}
        placeholder={segment.drawingId === null ? '留空段没有拍摄备注' : '例如：头部每两帧轻压 1mm'}
        defaultValue={segment.note ?? ''}
        onBlur={(e) => {
          const note = e.target.value;
          onCommit({
            ...project,
            segments: project.segments.map((s) =>
              s.id === segmentId
                ? { ...s, note: note.trim() ? note : undefined }
                : s,
            ),
          });
        }}
      />
    </div>
  );
}
