import { useMemo, useState } from 'react';
import type { DocState, RefEntry } from '../types';
import { findAffectedCitations, isSameEdition } from '../engine/numbering';
import { Modal } from './Modal';
import { IconAlert, IconCheck, IconMerge } from './icons';

interface MergeDialogProps {
  doc: DocState;
  a: RefEntry;
  b: RefEntry;
  onClose: () => void;
  onConfirm: (survivorId: string, mergedId: string, affectedItemIds: string[]) => void;
}

function EntryCard({ entry, checked, onPick, name }: { entry: RefEntry; checked: boolean; onPick: () => void; name: string }) {
  return (
    <label className={`merge-entry${checked ? ' is-survivor' : ''}`}>
      <input type="radio" name="survivor" checked={checked} onChange={onPick} />
      <span className="merge-entry-name">{name}（保留为正式条目）</span>
      <span className="merge-entry-title">《{entry.title}》</span>
      <span className="merge-entry-meta">
        {entry.author} · {entry.edition} · {entry.publisher} · {entry.year}
      </span>
      {entry.isbn && entry.isbn !== '—' && <span className="merge-entry-isbn">ISBN {entry.isbn}</span>}
    </label>
  );
}

export function MergeDialog({ doc, a, b, onClose, onConfirm }: MergeDialogProps) {
  const [survivorId, setSurvivorId] = useState(a.id);
  const [confirmed, setConfirmed] = useState(false);

  const affected = useMemo(() => findAffectedCitations(doc, [a.id, b.id]), [doc, a.id, b.id]);
  const sameEdition = useMemo(() => isSameEdition(a, b), [a, b]);
  const mergedId = survivorId === a.id ? b.id : a.id;
  const affectedIds = useMemo(() => Array.from(new Set(affected.map((x) => x.item.id))), [affected]);

  const entryOf = (id: string) => (id === a.id ? a : b);

  return (
    <Modal
      title="合并重复书目 · 先核对受影响的引用"
      subtitle="合并只会把两条确认同一版的记录归并为一条；被并入的条目从资料表移除，所有指向它的引用改按保留条目编号。"
      onClose={onClose}
      wide
      footer={
        <>
          <label className="confirm-check">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            我已逐条核对，确认这两条是同一版次的重复书目
          </label>
          <span className="modal-foot-spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!confirmed}
            onClick={() => onConfirm(survivorId, mergedId, affectedIds)}
          >
            <IconMerge size={15} /> 确认合并 {affectedIds.length} 处引用
          </button>
        </>
      }
    >
      {!sameEdition && (
        <div className="merge-warn">
          <IconAlert size={16} />
          <span>
            两条记录的版次 / 年份 / 书名信息不完全一致，它们可能是同名异版而非重复条目。
            请先回到资料表按版次核对；若仍要合并，请在下方勾选确认。
          </span>
        </div>
      )}
      {sameEdition && (
        <div className="merge-ok">
          <IconCheck size={16} />
          <span>书名、作者、版次、年份、出版社完全一致，符合“同一版重复录入”的合并条件。</span>
        </div>
      )}

      <div className="merge-entry-grid">
        <EntryCard entry={a} name="条目 A" checked={survivorId === a.id} onPick={() => setSurvivorId(a.id)} />
        <div className="merge-vs">⇄</div>
        <EntryCard entry={b} name="条目 B" checked={survivorId === b.id} onPick={() => setSurvivorId(b.id)} />
      </div>
      <p className="merge-pick-hint">点选单选框决定合并后保留哪一条的书目信息（两条内容一致时无差别）。</p>

      <h4 className="dialog-section-title">会受影响的引用（{affected.length} 个引用位置 / {affectedIds.length} 条引用实例）</h4>
      {affected.length === 0 ? (
        <p className="card-hint">当前可见章节中没有引用这两条资料；合并仍会清理资料表中的重复条目。</p>
      ) : (
        <ul className="affected-list">
          {affected.map(({ item, occurrence, currentNumber }) => {
            const refEntry = entryOf(item.refId);
            return (
              <li key={item.id} className="affected-item">
                <span className="affected-num">{currentNumber ?? '—'}</span>
                <span className="affected-body">
                  <span className="affected-loc">
                    {occurrence.sectionTitle} · 第 {occurrence.paragraphIndex + 1} 段
                  </span>
                  <span className="affected-ref">
                    指向：《{refEntry?.title ?? item.refId}》{refEntry?.edition ? `（${refEntry.edition}）` : ''}
                    {item.refId === mergedId ? ' → 合并后改归保留条目' : '（保留条目本身）'}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <p className="card-hint">
        合并后编号会立即重排并预览；随时可在右侧“已确认的合并”里撤回，撤回后编号与每处引用的来源都恢复到合并前。
      </p>
    </Modal>
  );
}
