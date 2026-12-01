import { useEffect, useMemo, useState } from 'react';
import type { DocState, RefEntry } from '../types';
import { INITIAL_DELETED_REFS, INITIAL_REFS, INITIAL_SECTIONS } from '../data/seed';
import {
  computeNumbering,
  findDuplicatePairs,
  findSameTitleDifferentEdition,
  type NumberingResult,
} from '../engine/numbering';
import {
  IconAlert,
  IconBook,
  IconCheck,
  IconLocate,
  IconMerge,
  IconUndo,
} from './icons';

export interface ChangeRow {
  key: string;
  refId: string;
  title: string;
  author: string;
  edition: string;
  from?: number;
  to: number;
  occurrenceItemId: string;
  kind: 'shift' | 'merged';
}

interface BibliographyPanelProps {
  doc: DocState;
  numbering: NumberingResult;
  changes: ChangeRow[];
  onLocateItem: (itemId: string) => void;
  onRequestMerge: (a: RefEntry, b: RefEntry) => void;
  onUndoMerge: (mergeId: string) => void;
  onRestoreDeleted: (refId: string) => void;
}

function RefFullText({ entry }: { entry: RefEntry }) {
  return (
    <span className="ref-full">
      {entry.author}：《{entry.title}》{entry.edition ? `，${entry.edition}` : ''}。
      {entry.publisher}，{entry.year}。
    </span>
  );
}

export function BibliographyPanel({
  doc,
  numbering,
  changes,
  onLocateItem,
  onRequestMerge,
  onUndoMerge,
  onRestoreDeleted,
}: BibliographyPanelProps) {
  const [picked, setPicked] = useState<string[]>([]);

  // 合并/撤回/重置后，清理已不存在于资料表的勾选项。
  useEffect(() => {
    setPicked((p) => p.filter((id) => doc.refs.some((r) => r.id === id)));
  }, [doc.refs]);

  const sameTitleGroups = useMemo(() => findSameTitleDifferentEdition(doc.refs), [doc.refs]);
  const duplicatePairs = useMemo(() => findDuplicatePairs(doc.refs), [doc.refs]);

  const togglePick = (id: string) => {
    setPicked((p) => {
      if (p.includes(id)) return p.filter((x) => x !== id);
      if (p.length >= 2) return [p[1], id]; // 最多选两条，新选替换最早一条
      return [...p, id];
    });
  };

  const pickedEntries = picked
    .map((id) => doc.refs.find((r) => r.id === id))
    .filter((r): r is RefEntry => Boolean(r));

  const openPickedMerge = () => {
    if (pickedEntries.length === 2) onRequestMerge(pickedEntries[0], pickedEntries[1]);
  };

  const survivorMergeCount = (refId: string) =>
    doc.merges.filter((m) => m.survivorId === refId).length;

  const uncitedRefs = doc.refs.filter((r) => !numbering.numberByRef.has(r.id));

  return (
    <div className="side-stack">
      {/* 变号追踪 */}
      <section className="card side-card" aria-label="变号追踪">
        <div className="card-head">
          <h3>
            <IconLocate size={16} /> 变号追踪
          </h3>
          <span className={`badge ${changes.length > 0 ? 'badge-warn' : 'badge-ok'}`}>
            {changes.length > 0 ? `${changes.length} 条变号` : '与原稿一致'}
          </span>
        </div>
        {changes.length === 0 ? (
          <p className="card-hint">
            当前编号与初始原稿一致。试着上移/下移章节、隐藏一节，或把某个引用移到别的章节，
            这里会列出新旧号码；点击任意号码可跳到该资料第一次出现的位置。
          </p>
        ) : (
          <ul className="change-list">
            {changes.map((c) => (
              <li key={c.key}>
                <button
                  type="button"
                  className="change-row"
                  onClick={() => onLocateItem(c.occurrenceItemId)}
                  title="跳转到该资料第一次出现的位置"
                >
                  <span className="change-nums">
                    {c.from !== undefined && <span className="num-old">{c.from}</span>}
                    {c.from !== undefined && <span className="num-arrow">→</span>}
                    <span className="num-new">{c.to}</span>
                  </span>
                  <span className="change-text">
                    <span className="change-title">《{c.title}》</span>
                    <span className="change-meta">
                      {c.author} · {c.edition}
                      {c.kind === 'merged' ? ' · 合并后归属' : ''}
                    </span>
                  </span>
                  <IconLocate size={15} className="change-locate-icon" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 断链提示 */}
      {numbering.missing.length > 0 && (
        <section className="card side-card alert-card" aria-label="已删除资料引用提示">
          <div className="card-head">
            <h3>
              <IconAlert size={16} /> 断链引用（资料已删除）
            </h3>
            <span className="badge badge-danger">{numbering.missing.length} 处</span>
          </div>
          <ul className="missing-list">
            {numbering.missing.map((m) => (
              <li key={m.item.id} className="missing-item">
                <div className="missing-info">
                  <div className="missing-title">
                    {m.tombstone ? (
                      <>
                        《{m.tombstone.title}》
                        <span className="edition-badge edition-danger">{m.tombstone.edition}</span>
                      </>
                    ) : (
                      <code>{m.rawRefId}</code>
                    )}
                  </div>
                  <div className="missing-meta">
                    {m.tombstone
                      ? `${m.tombstone.author} · ${m.tombstone.publisher} · ${m.tombstone.year}`
                      : '书目表中找不到该 id'}
                    {'　·　'}
                    {m.occurrence.sectionTitle.replace(/^第.+?节　/, '')} · 第 {m.occurrence.paragraphIndex + 1} 段
                  </div>
                </div>
                <div className="missing-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => onLocateItem(m.item.id)}
                  >
                    <IconLocate size={13} /> 定位
                  </button>
                  {m.tombstone && doc.deletedRefs.some((r) => r.id === m.tombstone!.id) && (
                    <button
                      type="button"
                      className="btn btn-soft btn-sm"
                      onClick={() => onRestoreDeleted(m.tombstone!.id)}
                    >
                      <IconCheck size={13} /> 恢复资料
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <p className="card-hint alert-hint">
            这些引用不会占用编号，其余资料的编号与资料表照常预览。
          </p>
        </section>
      )}

      {/* 资料表 */}
      <section className="card side-card" aria-label="末尾资料表">
        <div className="card-head">
          <h3>
            <IconBook size={16} /> 末尾资料表（当前预览）
          </h3>
          <span className="badge badge-neutral">{numbering.numbered.length} 条编号</span>
        </div>

        {/* 同名异版区分提示 */}
        {sameTitleGroups.map((group) => (
          <div className="edition-notice" key={group[0].id}>
            <div className="edition-notice-title">
              <IconAlert size={14} /> 同名异版：《{group[0].title}》
            </div>
            <div className="edition-notice-rows">
              {group.map((e) => {
                const n = numbering.numberByRef.get(e.id);
                return (
                  <button
                    type="button"
                    key={e.id}
                    className="edition-chip"
                    onClick={() => n !== undefined && onLocateItem(numbering.firstByRef.get(e.id)!.itemId)}
                    title="点击定位该版次第一次出现的位置"
                  >
                    <span className={`edition-badge ${e.edition.includes('3') ? 'edition-hot' : ''}`}>
                      {e.edition}
                    </span>
                    <span className="edition-year">{e.year}</span>
                    {n !== undefined && <span className="edition-num">#{n}</span>}
                  </button>
                );
              })}
            </div>
            <p className="edition-notice-hint">两条书名、作者、出版社相同，靠版次与年份区分；正文标记悬停可看版次。</p>
          </div>
        ))}

        {/* 疑似重复快捷合并 */}
        {duplicatePairs.length > 0 && (
          <div className="dup-notice">
            <div className="dup-notice-text">
              <IconMerge size={15} />
              <span>
                检测到 <strong>{duplicatePairs.length}</strong> 组同一版次的重复书目：
                《{duplicatePairs[0][0].title}》（{duplicatePairs[0][0].edition}）各有两条记录
              </span>
            </div>
            <button
              type="button"
              className="btn btn-soft btn-sm"
              onClick={() => onRequestMerge(duplicatePairs[0][0], duplicatePairs[0][1])}
            >
              <IconMerge size={13} /> 预览并合并
            </button>
          </div>
        )}

        {/* 合并勾选条 */}
        <div className="merge-bar">
          <span className="merge-bar-hint">勾选两条同一版的书目后合并：</span>
          <span className="merge-picked-count">已选 {pickedEntries.length}/2</span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={pickedEntries.length !== 2}
            onClick={openPickedMerge}
          >
            <IconMerge size={13} /> 预览受影响引用
          </button>
          {picked.length > 0 && (
            <button type="button" className="btn btn-link btn-sm" onClick={() => setPicked([])}>
              清除选择
            </button>
          )}
        </div>

        <ol className="ref-list">
          {numbering.numbered.map((nr) => {
            const entry = nr.entry;
            const changed = (() => {
              const old = BASELINE.numberByRef.get(entry.id);
              return old !== undefined && old !== nr.number;
            })();
            const pickedHere = picked.includes(entry.id);
            const mergedCount = survivorMergeCount(entry.id);
            return (
              <li className={`ref-row${changed ? ' ref-row-changed' : ''}${pickedHere ? ' ref-row-picked' : ''}`} key={entry.id}>
                <label className="pick-check" title="勾选用于合并">
                  <input
                    type="checkbox"
                    checked={pickedHere}
                    onChange={() => togglePick(entry.id)}
                    aria-label={`选择《${entry.title}》${entry.edition} 用于合并`}
                  />
                </label>
                <button
                  type="button"
                  className={`ref-num${changed ? ' ref-num-changed' : ''}`}
                  onClick={() => onLocateItem(nr.first.itemId)}
                  title={`编号 [${nr.number}]，点击定位第一次出现`}
                >
                  {nr.number}
                </button>
                <div className="ref-body">
                  <div className="ref-title-line">
                    <span className="ref-title">《{entry.title}》</span>
                    <span
                      className={`edition-badge${
                        sameTitleGroups.some((g) => g.some((e) => e.id === entry.id)) ? ' edition-hot' : ''
                      }`}
                    >
                      {entry.edition}
                    </span>
                    {mergedCount > 0 && <span className="badge badge-merge">已并入 {mergedCount} 条重复</span>}
                    {changed && <span className="badge badge-warn">变号</span>}
                  </div>
                  <RefFullText entry={entry} />
                  {entry.note && <div className="ref-note">{entry.note}</div>}
                  <div className="ref-occ">
                    <span className="ref-occ-label">引用 {nr.occurrences.length} 处：</span>
                    {nr.occurrences.map((o) => (
                      <button
                        type="button"
                        key={o.itemId}
                        className="occ-chip"
                        onClick={() => onLocateItem(o.itemId)}
                        title={`跳转到 ${o.sectionTitle} 第 ${o.paragraphIndex + 1} 段`}
                      >
                        {o.sectionTitle.replace(/^第.+?节　/, '')}·{o.paragraphIndex + 1}段
                      </button>
                    ))}
                  </div>
                </div>
              </li>
            );
          })}

          {uncitedRefs.map((entry) => (
            <li className={`ref-row ref-row-uncited${picked.includes(entry.id) ? ' ref-row-picked' : ''}`} key={entry.id}>
              <label className="pick-check" title="勾选用于合并">
                <input
                  type="checkbox"
                  checked={picked.includes(entry.id)}
                  onChange={() => togglePick(entry.id)}
                  aria-label={`选择《${entry.title}》${entry.edition} 用于合并`}
                />
              </label>
              <span className="ref-num ref-num-empty" title="当前可见章节未引用">
                —
              </span>
              <div className="ref-body">
                <div className="ref-title-line">
                  <span className="ref-title">《{entry.title}》</span>
                  <span className="edition-badge">{entry.edition}</span>
                  <span className="badge badge-neutral">未引用</span>
                </div>
                <RefFullText entry={entry} />
                <div className="ref-uncited-hint">当前可见章节没有引用这条资料，暂不占编号；隐藏的章节恢复显示后可能重新编号。</div>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* 合并记录与撤回 */}
      {doc.merges.length > 0 && (
        <section className="card side-card merge-history-card" aria-label="合并记录">
          <div className="card-head">
            <h3>
              <IconMerge size={16} /> 已确认的合并
            </h3>
            <span className="badge badge-merge">{doc.merges.length} 条</span>
          </div>
          <ul className="merge-history-list">
            {[...doc.merges].reverse().map((m) => (
              <li key={m.id} className="merge-history-item">
                <div className="merge-history-text">
                  <div className="merge-history-line">
                    <span className="merge-book merged-book">《{m.mergedSnapshot.title}》{m.mergedSnapshot.edition}</span>
                    <span className="merge-arrow">并入</span>
                    <span className="merge-book survivor-book">《{m.survivorSnapshot.title}》{m.survivorSnapshot.edition}</span>
                  </div>
                  <div className="merge-history-meta">
                    {m.affectedItemIds.length} 处引用受影响 · {new Date(m.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                  </div>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onUndoMerge(m.id)}>
                  <IconUndo size={13} /> 撤回
                </button>
              </li>
            ))}
          </ul>
          <p className="card-hint">撤回后，被并入的书目回到资料表，每处引用的来源与全部编号恢复到合并前。</p>
        </section>
      )}
    </div>
  );
}

// 初始原稿编号（模块级常量），用于资料表行内的“变号”标记。
const BASELINE = computeNumbering({
  sections: INITIAL_SECTIONS,
  refs: INITIAL_REFS,
  deletedRefs: INITIAL_DELETED_REFS,
});
