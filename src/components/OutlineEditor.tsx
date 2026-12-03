import type { Snapshot } from '../types';
import { engine } from '../useEngine';

interface Props {
  snap: Snapshot;
}

export function OutlineEditor({ snap }: Props) {
  const doc = snap.docs.find((d) => d.id === snap.currentDocId);
  if (!doc) return null;

  const canEdit = snap.role === 'holder' && !snap.crashed;

  return (
    <div className="card">
      <div className="doc-head">
        <div>
          <h2 style={{ margin: 0 }}>
            {doc.name}
            {doc.isPractice && <span className="badge practice" style={{ marginLeft: 8 }}>练习副本 · 源自 v{doc.sourceVersion}</span>}
          </h2>
          <div className="meta">
            正式版本 v{doc.version} · 最后保存：{doc.updatedBy} · {new Date(doc.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}
          </div>
        </div>
        {canEdit && <button className="primary" onClick={() => engine.addLine()}>+ 增加一行</button>}
      </div>

      {!canEdit && (
        <div className="readonly-note">
          {snap.crashed
            ? '本窗口连接已中断，内容冻结在崩溃前那一刻；恢复连接后会重新对齐正式版本。'
            : snap.draftSaved
              ? '只读视图：当前展示的是本窗口留存的草稿（未进入正式提纲），正式保存版本可在版本号中查看。'
              : `只读视图：你看到的是正式保存版本 v${doc.version}。要修改请先取得执笔权（直接接手或申请交接）。`}
        </div>
      )}

      {snap.buffer.map((line, idx) => (
        <div key={line.id} className={`outline-line ${canEdit ? '' : 'readonly'}`}>
          <div className="line-head">
            <input
              value={line.title}
              placeholder="标题"
              readOnly={!canEdit}
              onChange={(e) => engine.editLine(line.id, 'title', e.target.value)}
            />
            {canEdit && (
              <div className="line-actions">
                <button className="icon-btn" disabled={idx === 0} onClick={() => engine.moveLine(line.id, -1)}>↑</button>
                <button className="icon-btn" disabled={idx === snap.buffer.length - 1} onClick={() => engine.moveLine(line.id, 1)}>↓</button>
                <button className="icon-btn danger" onClick={() => engine.removeLine(line.id)}>删除</button>
              </div>
            )}
          </div>
          <textarea
            value={line.note}
            placeholder="备注"
            readOnly={!canEdit}
            onChange={(e) => engine.editLine(line.id, 'note', e.target.value)}
          />
        </div>
      ))}
    </div>
  );
}
