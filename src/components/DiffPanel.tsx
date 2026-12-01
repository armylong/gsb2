import type { BoardDef, OutletDiff } from '../types';

interface Props {
  board: BoardDef;
  diff: OutletDiff[] | null;
  hasSnapshot: boolean;
  onCapture: () => void;
  onClear: () => void;
}

const statusMeta: Record<OutletDiff['status'], { tag: string; text: string }> = {
  same: { tag: 'diff-same', text: '来源与路径均未变' },
  'source-changed': { tag: 'diff-changed', text: '换了供水来源' },
  'path-added': { tag: 'diff-added', text: '来源没变，只是多了一条路' },
  gained: { tag: 'diff-gained', text: '原来无水，现在来水' },
  lost: { tag: 'diff-lost', text: '原来有水，现在断了' },
  'still-dry': { tag: 'diff-dry', text: '前后都无水' },
};

export function DiffPanel({ board, diff, hasSnapshot, onCapture, onClear }: Props) {
  const label = (id: string) => board.nodes.find((n) => n.id === id)?.label ?? id;

  return (
    <section className="panel">
      <h2>开关前后并排核对</h2>
      <p className="hint">
        先拍一张"开关前"快照，再去拨阀；回来按出口对比：是换了水源，还是只多了一条备用路。
      </p>
      <div className="snapshot-actions">
        <button className="primary-btn" onClick={onCapture} disabled={hasSnapshot}>
          {hasSnapshot ? '已记录开关前快照' : '拍下开关前快照'}
        </button>
        {hasSnapshot && (
          <button className="ghost-btn" onClick={onClear}>
            清除快照
          </button>
        )}
      </div>

      {hasSnapshot && diff && (
        <table className="diff-table">
          <thead>
            <tr>
              <th>出口</th>
              <th>开关前</th>
              <th>开关后</th>
              <th>结论</th>
            </tr>
          </thead>
          <tbody>
            {diff.map((d) => (
              <tr key={d.outletId}>
                <td>{label(d.outletId)}</td>
                <td>{d.beforeSources.length ? d.beforeSources.map(label).join('、') : '无水'}</td>
                <td>{d.afterSources.length ? d.afterSources.map(label).join('、') : '无水'}</td>
                <td>
                  <span className={`diff-tag ${statusMeta[d.status].tag}`}>
                    {statusMeta[d.status].text}
                    {d.status === 'path-added' ? `（+${d.addedPathCount} 条）` : ''}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
