import type { Baseline, DiffEntry } from '../types';

interface Props {
  docTitle: string;
  baseline: Baseline | null;
  entries: DiffEntry[] | null;
  onSave: () => void;
  onInsertDup: () => void;
  onClose: () => void;
}

const STATUS_LABEL: Record<DiffEntry['status'], string> = {
  added: '新增',
  removed: '已删除',
  changed: '有改动',
  same: '一致',
};

/** 基准对照：按稳定 id 匹配条目，插入同名标题不会顶掉原条目 */
export default function DiffPanel({ docTitle, baseline, entries, onSave, onInsertDup, onClose }: Props) {
  return (
    <div className="diff-overlay" role="dialog" aria-label="基准对照">
      <div className="diff-panel">
        <div className="diff-head">
          <h2 className="panel-title">基准对照 · {docTitle}</h2>
          <div>
            <button onClick={onSave}>重新保存为基准</button>
            <button onClick={onInsertDup} title="在正文末尾插入一个与首条标题同名的新标题，验证对照仍按原条目匹配">
              插入同名标题（测试）
            </button>
            <button onClick={onClose}>关闭</button>
          </div>
        </div>
        {!baseline && <p className="dim">还没有基准。点击「保存为基准」把当前稿件存为对照起点。</p>}
        {baseline && entries && (
          <>
            <p className="dim">
              基准保存于 {new Date(baseline.savedAt).toLocaleString()}，共 {baseline.headings.length} 个标题；按条目 id 匹配，同名标题互不影响。
            </p>
            <table className="diff-table">
              <thead>
                <tr>
                  <th>标题</th>
                  <th>状态</th>
                  <th>变化</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.id} className={`st-${e.status}`}>
                    <td>{e.text}</td>
                    <td>{STATUS_LABEL[e.status]}</td>
                    <td>{e.changes?.join('；') ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </div>
  );
}
