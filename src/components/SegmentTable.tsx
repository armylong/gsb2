import type { RouteModel, RouteRecord, SegmentRecord } from '../types';
import { fmt, fmtSigned, parseNumberInput } from '../lib/geometry';

interface SegmentTableProps {
  route: RouteRecord;
  model: RouteModel;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onUpdateSegment: (id: string, patch: Partial<SegmentRecord>) => void;
  onToggleLock: (id: string) => void;
  onDeleteSegment: (id: string) => void;
  onAddSegment: () => void;
}

function LockIcon({ locked }: { locked: boolean }) {
  return locked ? (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.2" fill="currentColor" opacity="0.9" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="2.1" />
      <circle cx="12" cy="15.5" r="1.7" fill="var(--card)" />
    </svg>
  ) : (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.2" stroke="currentColor" strokeWidth="1.9" />
      <path d="M8 10.5V7.5a4 4 0 0 1 7.4-2.1" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

export default function SegmentTable({
  route,
  model,
  selectedId,
  onSelect,
  onUpdateSegment,
  onToggleLock,
  onDeleteSegment,
  onAddSegment,
}: SegmentTableProps) {
  return (
    <section className="card table-card" aria-label="逐段步测记录表">
      <div className="card-head">
        <h2 className="card-title">
          <span className="title-ico" aria-hidden="true">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none">
              <rect x="3" y="4" width="18" height="16" rx="2.5" stroke="currentColor" strokeWidth="2" />
              <path d="M3 9h18M9 9v11" stroke="currentColor" strokeWidth="2" />
            </svg>
          </span>
          逐段手记表
        </h2>
        <span className="badge badge-gray">点击行 ↔ 图上段 双向定位</span>
        <div className="head-spacer">
          <button type="button" className="btn btn-quiet" onClick={onAddSegment}>
            ＋ 新增一段
          </button>
        </div>
        <p className="card-sub">
          角度约定：方位角 0°=正北、顺时针（90°=东）；相对转角右转为正、左转为负。角度可填 360、450、-90
          等越界值，“累计原值”保留记录链条，“归一方位”用于绘图。空着的格子表示没录全。
        </p>
      </div>

      <div className="table-scroll">
        <table className="seg-table">
          <thead>
            <tr>
              <th>#</th>
              <th>段名 / 位置</th>
              <th>朝向录入</th>
              <th>角度 / 转角 (°)</th>
              <th>累计原值 (°)</th>
              <th>归一方位 (°)</th>
              <th>步数</th>
              <th>步长 (m/步)</th>
              <th>段长 (m)</th>
              <th>Δx 东 (m)</th>
              <th>Δy 北 (m)</th>
              <th>累计终点 (x, y)</th>
              <th>锁定</th>
              <th>删除</th>
            </tr>
          </thead>
          <tbody>
            {route.segments.map((seg, i) => {
              const rs = model.resolved[i];
              const endV = model.vertices[i + 1];
              const selected = selectedId === seg.id;
              return (
                <tr
                  key={seg.id}
                  id={`seg-row-${seg.id}`}
                  className={selected ? 'row-selected' : undefined}
                  onClick={() => onSelect(seg.id)}
                  aria-selected={selected}
                >
                  <td className="idx-cell">{i + 1}</td>
                  <td className="name-cell">
                    <input
                      className="name-input"
                      value={seg.name}
                      aria-label={`第 ${i + 1} 段名称`}
                      onChange={(e) => onUpdateSegment(seg.id, { name: e.target.value })}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </td>
                  <td>
                    <select
                      className="mode-select"
                      value={seg.angleMode}
                      aria-label={`第 ${i + 1} 段朝向录入方式`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        onUpdateSegment(seg.id, { angleMode: e.target.value as SegmentRecord['angleMode'] })
                      }
                    >
                      <option value="absolute">绝对方位</option>
                      <option value="relative">相对转角</option>
                    </select>
                  </td>
                  <td>
                    <input
                      className={`cell-input angle ${seg.angleInput === null ? 'is-missing' : ''}`}
                      type="number"
                      step="any"
                      value={seg.angleInput === null ? '' : seg.angleInput}
                      placeholder="未录"
                      aria-label={`第 ${i + 1} 段角度`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onUpdateSegment(seg.id, { angleInput: parseNumberInput(e.target.value) })}
                    />
                  </td>
                  <td>
                    {rs?.cumulativeBearing === null || rs?.cumulativeBearing === undefined ? (
                      <span className="cell-missing-tag">—</span>
                    ) : (
                      <span className="cell-static" title="沿相对转角链累加、未归一化的朝向">
                        {fmt(rs.cumulativeBearing, 1)}
                        {rs.wrapTurns !== 0 && (
                          <span className="badge badge-violet" style={{ marginLeft: 5, padding: '1px 6px' }} title="该累计值跨过整圈">
                            跨{Math.abs(rs.wrapTurns)}圈
                          </span>
                        )}
                      </span>
                    )}
                  </td>
                  <td>
                    <span className="cell-static muted">{rs?.bearing === null || rs?.bearing === undefined ? '—' : fmt(rs.bearing, 1)}</span>
                  </td>
                  <td>
                    <input
                      className={`cell-input ${seg.steps === null ? 'is-missing' : ''}`}
                      type="number"
                      step="1"
                      min="0"
                      value={seg.steps === null ? '' : seg.steps}
                      placeholder="未录"
                      aria-label={`第 ${i + 1} 段步数`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onUpdateSegment(seg.id, { steps: parseNumberInput(e.target.value) })}
                    />
                  </td>
                  <td>
                    <input
                      className={`cell-input ${seg.pace === null ? 'is-missing' : ''}`}
                      type="number"
                      step="any"
                      min="0"
                      value={seg.pace === null ? '' : seg.pace}
                      placeholder="未录"
                      aria-label={`第 ${i + 1} 段步长`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onUpdateSegment(seg.id, { pace: parseNumberInput(e.target.value) })}
                    />
                  </td>
                  <td>
                    {rs?.length === null || rs?.length === undefined ? (
                      <span className="cell-missing-tag">未录全</span>
                    ) : (
                      <span className="cell-static">{fmt(rs.length, 2)}</span>
                    )}
                  </td>
                  <td>
                    {rs?.displacement ? (
                      <span className="cell-static">{fmtSigned(rs.displacement.dx, 2)}</span>
                    ) : (
                      <span className="cell-missing-tag">—</span>
                    )}
                  </td>
                  <td>
                    {rs?.displacement ? (
                      <span className="cell-static">{fmtSigned(rs.displacement.dy, 2)}</span>
                    ) : (
                      <span className="cell-missing-tag">—</span>
                    )}
                  </td>
                  <td>
                    {endV ? (
                      <span className="cell-static muted">
                        ({fmt(endV.x, 2)}, {fmt(endV.y, 2)})
                      </span>
                    ) : (
                      <span className="cell-missing-tag">不可定位</span>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className={`lock-btn ${seg.locked ? 'locked' : ''}`}
                      aria-pressed={seg.locked}
                      title={seg.locked ? '已锁定：试调时该段位移不变（点击解锁）' : '锁定该段：试调时位移保持不变'}
                      aria-label={`${seg.locked ? '解锁' : '锁定'}第 ${i + 1} 段`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect(seg.id);
                        onToggleLock(seg.id);
                      }}
                    >
                      <LockIcon locked={seg.locked} />
                    </button>
                  </td>
                  <td>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="row-del"
                        title="删除该段"
                        aria-label={`删除第 ${i + 1} 段`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteSegment(seg.id);
                        }}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                          <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m2 0-1 13a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1L6 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="table-foot">
        <span>
          共 {route.segments.length} 段 · 已锁定 {route.segments.filter((s) => s.locked).length} 段 ·
          录全 {model.resolved.filter((r) => r.complete).length} 段
        </span>
        <span style={{ marginLeft: 'auto' }}>所有修改只作用于当前工作记录；切换路线或点“恢复原始手记”可回到内置数据。</span>
      </div>
    </section>
  );
}
