import type { RawReading, RowStatus } from '../types';
import type { RoomModel } from '../lib/core';

const STATUS_LABEL: Record<RowStatus, { text: string; cls: string }> = {
  'duplicate-ignored': { text: '重复日期·已忽略', cls: 'warn' },
  'duplicate-used': { text: '重复日期·采用此条', cls: 'warn' },
  'duplicate-conflict': { text: '重复且数值不一致·采用此条', cls: 'bad' },
  decrease: { text: '读数倒退', cls: 'bad' },
  'swap-start': { text: '换表起点', cls: 'info' },
};

interface Props {
  model: RoomModel;
  onChange(id: string, patch: Partial<RawReading>): void;
  onAdd(): void;
  onDelete(id: string): void;
}

/** 抄表输入表: 每行可改, 异常行带状态标记 */
export function ReadingTable(p: Props) {
  return (
    <div className="table-wrap">
      <table className="grid">
        <thead>
          <tr>
            <th>时间</th>
            <th>累计读数 (kWh)</th>
            <th>换表</th>
            <th>备注</th>
            <th>状态</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {p.model.rows.map(({ reading: r, status, effective }) => (
            <tr
              key={r.id}
              id={`row-${r.id}`}
              className={effective ? '' : 'row-ignored'}
            >
              <td>
                <input
                  type="datetime-local"
                  value={r.time}
                  onChange={(e) => p.onChange(r.id, { time: e.target.value })}
                />
              </td>
              <td>
                <input
                  type="number"
                  step="0.1"
                  value={r.value}
                  onChange={(e) =>
                    p.onChange(r.id, { value: Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0 })
                  }
                />
              </td>
              <td className="center">
                <input
                  type="checkbox"
                  checked={r.meterSwap}
                  onChange={(e) => p.onChange(r.id, { meterSwap: e.target.checked })}
                />
              </td>
              <td>
                <input
                  type="text"
                  value={r.note ?? ''}
                  placeholder="—"
                  onChange={(e) => p.onChange(r.id, { note: e.target.value })}
                />
              </td>
              <td>
                {status.map((s) => (
                  <span key={s} className={`badge ${STATUS_LABEL[s].cls}`}>
                    {STATUS_LABEL[s].text}
                  </span>
                ))}
              </td>
              <td>
                <button className="link" onClick={() => p.onDelete(r.id)}>
                  删除
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn" onClick={p.onAdd}>
        + 添加一行读数
      </button>
    </div>
  );
}
