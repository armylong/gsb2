import type { WindowRange, WindowStats } from '../types';
import { fmtTime, fmtTimeFull, KIND_LABEL } from '../lib/core';

interface RoomStat {
  label: string;
  stats: WindowStats;
}

interface Props {
  win: WindowRange | null;
  rooms: RoomStat[];
  onExport(): void;
  onClear(): void;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** 窗口统计面板: 最大平均功率、覆盖比例、统计用到的段 */
export function WindowPanel(p: Props) {
  if (!p.win) {
    return (
      <section className="panel">
        <h2>时间窗口统计</h2>
        <p className="muted">在任意一张曲线上按住拖动, 框选一个时间窗口。</p>
      </section>
    );
  }
  const a = Math.min(p.win.a, p.win.b);
  const b = Math.max(p.win.a, p.win.b);
  return (
    <section className="panel">
      <h2>
        时间窗口统计{' '}
        <span className="muted">
          {fmtTimeFull(a)} ~ {fmtTimeFull(b)}(共 {((b - a) / 3_600_000).toFixed(2)} 小时)
        </span>
      </h2>
      <div className="window-rooms">
        {p.rooms.map(({ label, stats }) => (
          <div key={label} className="window-room">
            <h3>{label}</h3>
            <dl className="stats">
              <dt>窗口内总用量</dt>
              <dd>{stats.usageTotal.toFixed(2)} kWh(其中实测口径 {stats.usageConfirmed.toFixed(2)})</dd>
              <dt>最大平均功率</dt>
              <dd>
                {stats.maxAvg == null ? '无可确认数据' : `${stats.maxAvg.toFixed(3)} kW`}
                {stats.maxItem && (
                  <span className="muted">
                    {' '}
                    出现在 {fmtTime(stats.maxItem.startMs)} ~ {fmtTime(stats.maxItem.endMs)}
                    {stats.maxItem.estimated ? '(补算段)' : '(实测段)'}
                  </span>
                )}
              </dd>
              <dt>能确认的覆盖比例</dt>
              <dd>
                {pct(stats.coverage)}
                <span className="muted">(含估算 {pct(stats.coverageWithEst)})</span>
              </dd>
            </dl>
            <table className="grid small">
              <thead>
                <tr>
                  <th>统计用到的段</th>
                  <th>类型</th>
                  <th>用量(kWh)</th>
                </tr>
              </thead>
              <tbody>
                {stats.segmentsUsed.map((s) => (
                  <tr key={s.id} className={`kind-${s.kind}`}>
                    <td>
                      {fmtTime(s.startMs)} → {fmtTime(s.endMs)}
                    </td>
                    <td>{KIND_LABEL[s.kind]}</td>
                    <td>{s.usage == null ? '不计入' : s.usage.toFixed(1)}</td>
                  </tr>
                ))}
                {stats.segmentsUsed.length === 0 && (
                  <tr>
                    <td colSpan={3} className="muted">
                      窗口内没有任何读数段
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ))}
      </div>
      <div className="actions">
        <button className="btn primary" onClick={p.onExport}>
          导出窗口核对表 (CSV)
        </button>
        <button className="btn" onClick={p.onClear}>
          清除窗口
        </button>
      </div>
    </section>
  );
}
