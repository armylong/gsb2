import { useCallback, useMemo, useReducer, useRef, useState } from 'react';
import type { RefEntry } from './types';
import { INITIAL_DELETED_REFS, INITIAL_REFS, INITIAL_SECTIONS, createInitialState } from './data/seed';
import { computeNumbering } from './engine/numbering';
import { docReducer } from './state/reducer';
import { SectionCard } from './components/SectionCard';
import { BibliographyPanel, type ChangeRow } from './components/BibliographyPanel';
import { MergeDialog } from './components/MergeDialog';
import { MoveDialog } from './components/MoveDialog';
import { ExportDialog } from './components/ExportDialog';
import { IconBook, IconCheck, IconDownload, IconLocate, IconMove, IconReset, IconX } from './components/icons';

interface ToastState {
  id: number;
  text: string;
}

export default function App() {
  const [doc, dispatch] = useReducer(docReducer, undefined, () => createInitialState());

  // 初始原稿编号（所有操作之前的基线），用于“变号”标记。
  const baseline = useMemo(
    () =>
      computeNumbering({
        sections: INITIAL_SECTIONS,
        refs: INITIAL_REFS,
        deletedRefs: INITIAL_DELETED_REFS,
      }),
    [],
  );

  // 主稿当前编号：只遍历未隐藏章节；合并别名生效。
  const numbering = useMemo(
    () =>
      computeNumbering({
        sections: doc.sections.filter((s) => !s.hidden),
        refs: doc.refs,
        deletedRefs: doc.deletedRefs,
        merges: doc.merges,
      }),
    [doc],
  );

  const [moveGroupId, setMoveGroupId] = useState<string | null>(null);
  const [mergeTarget, setMergeTarget] = useState<{ a: RefEntry; b: RefEntry } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [flashGroupId, setFlashGroupId] = useState<string | null>(null);
  const [focusRefId, setFocusRefId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const flashTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((text: string) => {
    setToast({ id: Date.now(), text });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  /** 点击号码 / 定位按钮：滚动到该引用实例所在标记并闪烁。 */
  const locateItem = useCallback(
    (itemId: string) => {
      const occ = numbering.occurrencesByItem.get(itemId);
      if (!occ) return;
      const el = document.getElementById(`citegroup-${occ.groupId}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setFlashGroupId(occ.groupId);
      const state = numbering.groups.get(occ.groupId)?.items.find((i) => i.item.id === itemId);
      setFocusRefId(state?.canonicalRefId ?? null);
      if (flashTimer.current) window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => setFlashGroupId(null), 2200);
    },
    [numbering],
  );

  // 变号清单：现存条目编号相对基线的位移 + 被合并条目归并后的号码变化。
  const changes = useMemo<ChangeRow[]>(() => {
    const rows: ChangeRow[] = [];
    for (const nr of numbering.numbered) {
      const from = baseline.numberByRef.get(nr.refId);
      if (from !== undefined && from !== nr.number) {
        rows.push({
          key: `shift-${nr.refId}`,
          refId: nr.refId,
          title: nr.entry.title,
          author: nr.entry.author,
          edition: nr.entry.edition,
          from,
          to: nr.number,
          occurrenceItemId: nr.first.itemId,
          kind: 'shift',
        });
      }
    }
    for (const m of doc.merges) {
      const from = baseline.numberByRef.get(m.mergedId);
      const to = numbering.numberByRef.get(m.survivorId);
      const first = numbering.firstByRef.get(m.survivorId);
      if (from !== undefined && to !== undefined && first) {
        rows.push({
          key: `merge-${m.id}`,
          refId: m.survivorId,
          title: m.mergedSnapshot.title,
          author: m.mergedSnapshot.author,
          edition: m.mergedSnapshot.edition,
          from,
          to,
          occurrenceItemId: first.itemId,
          kind: 'merged',
        });
      }
    }
    return rows;
  }, [numbering, baseline, doc.merges]);

  const refLabel = useCallback(
    (refId: string): string => {
      const active = doc.refs.find((r) => r.id === refId);
      if (active) return `${active.title} ${active.edition}`;
      const ghost = doc.deletedRefs.find((r) => r.id === refId);
      if (ghost) return `${ghost.title}（已删除）`;
      return refId;
    },
    [doc.refs, doc.deletedRefs],
  );

  const allItemCount = useMemo(
    () =>
      doc.sections.reduce(
        (n, s) =>
          n +
          s.paragraphs.reduce(
            (m, p) =>
              m +
              p.segments.reduce(
                (k, seg) => k + (seg.kind === 'cite' ? seg.items.length : 0),
                0,
              ),
            0,
          ),
        0,
      ),
    [doc.sections],
  );

  const hiddenCount = doc.sections.filter((s) => s.hidden).length;
  const focusEntry = focusRefId ? doc.refs.find((r) => r.id === focusRefId) : null;

  const handleReset = () => {
    dispatch({ type: 'RESET' });
    setMoveGroupId(null);
    setMergeTarget(null);
    setFocusRefId(null);
    showToast('已恢复初始示例讲义与书目（所有调整与合并均已清空）');
  };

  const handleConfirmMerge = (survivorId: string, mergedId: string, affectedItemIds: string[]) => {
    dispatch({ type: 'CONFIRM_MERGE', survivorId, mergedId, affectedItemIds });
    setMergeTarget(null);
    showToast(`合并完成：${affectedItemIds.length} 处引用已归并，编号与资料表已重排，可随时撤回`);
  };

  const handleMoveItem = (itemId: string, targetSectionId: string, targetParagraphId: string) => {
    dispatch({ type: 'MOVE_CITATION', itemId, targetSectionId, targetParagraphId });
    setMoveGroupId(null);
    showToast('引用已移动到目标章节，文内编号与末尾资料表已同步重算');
  };

  const handleUndoMerge = (mergeId: string) => {
    dispatch({ type: 'UNDO_MERGE', mergeId });
    showToast('已撤回合并：书目回到资料表，每处引用的来源与编号恢复合并前');
  };

  const handleRestoreDeleted = (refId: string) => {
    dispatch({ type: 'RESTORE_DELETED', refId });
    showToast('已把该资料恢复到末尾资料表并重新编号');
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <IconBook size={22} />
          </div>
          <div className="brand-text">
            <h1>讲义编号校对台</h1>
            <p>本地运行 · 按首次出现编号 · 连号范围 · 章节调整 / 重复合并 / 节选导出</p>
          </div>
        </div>
        <div className="topbar-actions">
          <div className="stat-chips" aria-label="文档统计">
            <span className="stat-chip">
              <b>{doc.sections.length}</b> 节
              {hiddenCount > 0 ? <em>隐藏 {hiddenCount}</em> : null}
            </span>
            <span className="stat-chip">
              <b>{doc.refs.length}</b> 条书目
            </span>
            <span className="stat-chip">
              <b>{allItemCount}</b> 处引用
            </span>
            <span className={`stat-chip${numbering.missing.length > 0 ? ' stat-chip-danger' : ''}`}>
              <b>{numbering.missing.length}</b> 断链
            </span>
          </div>
          <button type="button" className="btn btn-ghost" onClick={handleReset}>
            <IconReset size={15} /> 恢复示例
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setExportOpen(true)}>
            <IconDownload size={15} /> 导出选中章节
          </button>
        </div>
      </header>

      <div className="layout">
        <main className="doc-column">
          <div className="legend-bar">
            <span className="legend-item">
              <i className="legend-swatch swatch-num">1</i> 号码可点击，跳到首次出现
            </span>
            <span className="legend-item">
              <i className="legend-swatch swatch-changed">2</i> 相对原稿变号
            </span>
            <span className="legend-item">
              <i className="legend-swatch swatch-missing">!</i> 资料已删除
            </span>
            <span className="legend-item">
              <IconMove size={14} /> 标记旁按钮移动引用
            </span>
            {focusEntry ? (
              <button type="button" className="focus-chip" onClick={() => setFocusRefId(null)}>
                <IconLocate size={13} /> 定位中：《{focusEntry.title}》{focusEntry.edition}
                <IconX size={12} />
              </button>
            ) : null}
          </div>

          {doc.sections.map((section, index) => (
            <SectionCard
              key={section.id}
              section={section}
              index={index}
              total={doc.sections.length}
              numbering={numbering}
              baseline={baseline}
              focusCanonicalId={focusRefId}
              flashingGroupId={flashGroupId}
              refLabel={refLabel}
              onMoveSection={(sectionId, direction) =>
                dispatch({ type: 'MOVE_SECTION', sectionId, direction })
              }
              onToggleHidden={(sectionId) => dispatch({ type: 'TOGGLE_HIDDEN', sectionId })}
              onLocateItem={locateItem}
              onOpenMove={setMoveGroupId}
            />
          ))}

          <footer className="doc-footer">
            <p>
              编号规则：按章节当前顺序中各资料第一次出现的位置从 1 连续编号；同一条资料被多处引用只占一个号；
              同一处引用多条时，只有连续的一组号码合并显示为范围（如 3-4），不连续的逐个列出（如 1,4）。
            </p>
          </footer>
        </main>

        <aside className="side-column">
          <BibliographyPanel
            doc={doc}
            numbering={numbering}
            changes={changes}
            onLocateItem={locateItem}
            onRequestMerge={(a, b) => setMergeTarget({ a, b })}
            onUndoMerge={handleUndoMerge}
            onRestoreDeleted={handleRestoreDeleted}
          />
        </aside>
      </div>

      {moveGroupId ? (
        <MoveDialog
          doc={doc}
          groupId={moveGroupId}
          numbering={numbering}
          onClose={() => setMoveGroupId(null)}
          onMoveItem={handleMoveItem}
        />
      ) : null}

      {mergeTarget ? (
        <MergeDialog
          doc={doc}
          a={mergeTarget.a}
          b={mergeTarget.b}
          onClose={() => setMergeTarget(null)}
          onConfirm={handleConfirmMerge}
        />
      ) : null}

      {exportOpen ? <ExportDialog doc={doc} onClose={() => setExportOpen(false)} onToast={showToast} /> : null}

      {toast ? (
        <div className="toast" key={toast.id} role="status">
          <IconCheck size={16} />
          <span>{toast.text}</span>
        </div>
      ) : null}
    </div>
  );
}
