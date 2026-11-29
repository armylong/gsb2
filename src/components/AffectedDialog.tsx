import { useMemo, useState } from 'react';
import type { Doc, LinkOcc } from '../types';
import {
  applyLinkReplacement,
  buildRaw,
  findRefsToPara,
  findTitleRefs,
  locatePara,
  paraLocLabel,
} from '../links';
import { useStore } from '../store';

export type DialogReq =
  | { kind: 'rename'; docId: string; chapterId: string }
  | { kind: 'move'; docId: string; paraId: string };

export function AffectedDialog({ req, onClose }: { req: DialogReq; onClose: () => void }) {
  const { state, dispatch } = useStore();
  const docs = state.docs;

  if (req.kind === 'rename') {
    return <RenameDialog req={req} docs={docs} onClose={onClose} dispatch={dispatch} />;
  }
  return <MoveDialog req={req} docs={docs} onClose={onClose} dispatch={dispatch} />;
}

function RenameDialog({
  req,
  docs,
  onClose,
  dispatch,
}: {
  req: Extract<DialogReq, { kind: 'rename' }>;
  docs: Doc[];
  onClose: () => void;
  dispatch: ReturnType<typeof useStore>['dispatch'];
}) {
  const doc = docs.find((d) => d.id === req.docId)!;
  const chapter = doc.chapters.find((c) => c.id === req.chapterId)!;
  const [newTitle, setNewTitle] = useState(chapter.title);
  const affected = useMemo(() => findTitleRefs(docs, chapter.title), [docs, chapter.title]);
  const [checked, setChecked] = useState<boolean[]>(() => affected.map(() => true));

  const apply = () => {
    let next = docs.map((d) =>
      d.id !== req.docId
        ? d
        : {
            ...d,
            chapters: d.chapters.map((c) =>
              c.id !== req.chapterId ? c : { ...c, title: newTitle.trim() || c.title },
            ),
          },
    );
    const finalTitle = newTitle.trim() || chapter.title;
    affected.forEach((occ, i) => {
      if (!checked[i]) return; // 明确保留原文
      const display = occ.display === chapter.title ? finalTitle : occ.display;
      next = applyLinkReplacement(
        next,
        occ.docId,
        occ.paraId,
        occ.index,
        buildRaw({ kind: 'title', title: finalTitle }, display),
      );
    });
    const kept = affected.length - checked.filter(Boolean).length;
    dispatch({
      type: 'batch',
      next,
      label: `改标题「${chapter.title}」→「${finalTitle}」(更新 ${checked.filter(Boolean).length} 条引用${kept ? `,保留 ${kept} 条` : ''})`,
    });
    onClose();
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h3>
          改标题:《{doc.title}》{chapter.num} {chapter.title}
        </h3>
        <label className="field">
          新标题
          <input
            autoFocus
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && apply()}
          />
        </label>
        <AffectedList
          affected={affected}
          docs={docs}
          checked={checked}
          setChecked={setChecked}
          preview={() => `→ [[${newTitle.trim() || chapter.title}]]`}
        />
        <DialogButtons
          onCancel={onClose}
          onOk={apply}
          okLabel={`应用(更新 ${checked.filter(Boolean).length}/${affected.length} 条引用)`}
        />
      </div>
    </div>
  );
}

function MoveDialog({
  req,
  docs,
  onClose,
  dispatch,
}: {
  req: Extract<DialogReq, { kind: 'move' }>;
  docs: Doc[];
  onClose: () => void;
  dispatch: ReturnType<typeof useStore>['dispatch'];
}) {
  const doc = docs.find((d) => d.id === req.docId)!;
  const loc = locatePara(doc, req.paraId)!;
  const targets = docs.flatMap((d) =>
    d.chapters
      .filter((c) => !(d.id === req.docId && c.id === loc.chapter.id))
      .map((c) => ({ docId: d.id, chapterId: c.id, label: `《${d.title}》${c.num} ${c.title}` })),
  );
  const [targetKey, setTargetKey] = useState(targets[0] ? `${targets[0].docId}/${targets[0].chapterId}` : '');
  const affected = useMemo(
    () => findRefsToPara(docs, req.docId, loc.chapter.num, req.paraId),
    [docs, req.docId, loc.chapter.num, req.paraId],
  );
  const [checked, setChecked] = useState<boolean[]>(() => affected.map(() => true));

  const target = targets.find((t) => `${t.docId}/${t.chapterId}` === targetKey);
  const targetChapter = target
    ? docs.find((d) => d.id === target.docId)!.chapters.find((c) => c.id === target.chapterId)!
    : null;

  const apply = () => {
    if (!target || !targetChapter) return;
    // 段落正文与其内部引用随段落一起走;勾选的外部入链改指新位置
    let next: Doc[] = docs.map((d) => {
      if (d.id === req.docId) {
        return {
          ...d,
          chapters: d.chapters.map((c) =>
            c.id === loc.chapter.id
              ? { ...c, paras: c.paras.filter((p) => p.id !== req.paraId) }
              : c,
          ),
        };
      }
      return d;
    });
    next = next.map((d) =>
      d.id !== target.docId
        ? d
        : {
            ...d,
            chapters: d.chapters.map((c) =>
              c.id === target.chapterId ? { ...c, paras: [...c.paras, loc.para] } : c,
            ),
          },
    );
    affected.forEach((occ, i) => {
      if (!checked[i]) return;
      next = applyLinkReplacement(
        next,
        occ.docId,
        occ.paraId,
        occ.index,
        buildRaw(
          { kind: 'ref', docId: target.docId, chapter: targetChapter.num, para: req.paraId },
          occ.display,
        ),
      );
    });
    const kept = affected.length - checked.filter(Boolean).length;
    dispatch({
      type: 'batch',
      next,
      label: `移动段落 ${req.paraId} → ${target.label}(更新 ${checked.filter(Boolean).length} 条入链${kept ? `,保留 ${kept} 条` : ''})`,
    });
    dispatch({ type: 'select', docId: target.docId, paraId: req.paraId });
    onClose();
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h3>
          移动段落 {req.paraId}(当前:《{doc.title}》{loc.chapter.num} {loc.chapter.title})
        </h3>
        <p className="snippet">{loc.para.text}</p>
        <label className="field">
          移动到章节
          <select value={targetKey} onChange={(e) => setTargetKey(e.target.value)}>
            {targets.map((t) => (
              <option key={`${t.docId}/${t.chapterId}`} value={`${t.docId}/${t.chapterId}`}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <AffectedList
          affected={affected}
          docs={docs}
          checked={checked}
          setChecked={setChecked}
          preview={() =>
            targetChapter ? `→ [[${target?.docId}/${targetChapter.num}#${req.paraId}]]` : ''
          }
        />
        <DialogButtons
          onCancel={onClose}
          onOk={apply}
          okLabel={`移动并更新 ${checked.filter(Boolean).length}/${affected.length} 条入链`}
        />
      </div>
    </div>
  );
}

function AffectedList({
  affected,
  docs,
  checked,
  setChecked,
  preview,
}: {
  affected: LinkOcc[];
  docs: Doc[];
  checked: boolean[];
  setChecked: (v: boolean[]) => void;
  preview: (occ: LinkOcc) => string;
}) {
  return (
    <div className="affected">
      <div className="pane-title">受影响的链接({affected.length})— 勾选 = 批量更新,不勾 = 明确保留原文</div>
      {affected.length === 0 && <div className="hint">没有链接指向它,可直接应用。</div>}
      {affected.map((occ, i) => (
        <label key={i} className="affected-row">
          <input
            type="checkbox"
            checked={checked[i] ?? false}
            onChange={(e) => {
              const v = [...checked];
              v[i] = e.target.checked;
              setChecked(v);
            }}
          />
          <span className="affected-loc">
            {paraLocLabel(docs, occ.docId, occ.paraId)} · {occ.paraId}
          </span>
          <code>{occ.raw}</code>
          {checked[i] && <span className="preview">{preview(occ)}</span>}
        </label>
      ))}
    </div>
  );
}

function DialogButtons({
  onCancel,
  onOk,
  okLabel,
}: {
  onCancel: () => void;
  onOk: () => void;
  okLabel: string;
}) {
  return (
    <div className="dialog-btns">
      <button onClick={onCancel}>取消(Esc)</button>
      <button className="primary" onClick={onOk}>
        {okLabel}
      </button>
    </div>
  );
}
