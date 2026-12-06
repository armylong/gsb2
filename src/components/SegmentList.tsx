import type { Segment } from '../types';
import { fmtTime, KIND_LABEL } from '../lib/core';

interface Props {
  segments: Segment[];
  changedSegIds: Set<string>;
  onLocateRow(rowId: string): void;
}

/** 区间明细: 相邻两笔的用量与平均功率, 可回到输入行 */
export function SegmentList(p: Props) {
  return (
    <div className="table-wrap">
      <table className="grid">
        <thead>
          <tr>
            <th>区间</th>
            <th>时长(h)</th>
            <th>类型</th>
            <th>用量(kWh)</th>
            <th>平均功率(kW)</th>
            <th>回到输入</th>
          </tr>
        </thead>
        <tbody>
          {p.segments.map((s) => (
            <tr
              key={s.id}
              id={`seg-${s.id}`}
              className={`${p.changedSegIds.has(s.id) ? 'row-changed' : ''} kind-${s.kind}`}
            >
              <td>
                {fmtTime(s.startMs)} → {fmtTime(s.endMs)}
                {p.changedSegIds.has(s.id) && <span className="badge changed">本次修改</span>}
              </td>
              <td>{s.hours}</td>
              <td>
                <span className={`badge kind-${s.kind}`}>{KIND_LABEL[s.kind]}</span>
              </td>
              <td>{s.usage == null ? '不可算' : s.usage.toFixed(1)}</td>
              <td>{s.avgPower == null ? '—' : s.avgPower.toFixed(3)}</td>
              <td>
                <button className="link" onClick={() => p.onLocateRow(s.start.id)}>
                  起点
                </button>
                <button className="link" onClick={() => p.onLocateRow(s.end.id)}>
                  终点
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
