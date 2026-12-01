import { useMemo, useState } from 'react';
import type { DocState } from '../types';
import { buildExport, copyText, downloadMarkdown } from '../engine/export';
import { Modal } from './Modal';
import { IconAlert, IconCheck, IconCopy, IconDownload, IconFile } from './icons';

interface ExportDialogProps {
  doc: DocState;
  onClose: () => void;
  onToast: (text: string) => void;
}

/** 导出预览里的只读标记（独立编号视图）。 */
function ExportMarker({ groupId, bundle }: { groupId: string; bundle: ReturnType<typeof buildExport> }) {
  const view = bundle.result.groups.get(groupId);
  if (!view) return null;
  return (
    <span className="export-marker">
      {view.label && <span className="export-marker-nums">[{view.label}]</span>}
      {view.items
        .filter((it) => it.missing)
        .map((it) => (
          <span className="export-marker-missing" key={it.item.id}>
            [资料缺失：{it.entry ? `《${it.entry.title}》` : it.rawRefId}]
          </span>
        ))}
    </span>
  );
}

export function ExportDialog({ doc, onClose, onToast }: ExportDialogProps) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set(doc.sections.map((s) => s.id)));
  const [copied, setCopied] = useState(false);

  const bundle = useMemo(() => buildExport(doc, checked), [doc, checked]);
  const allChecked = checked.size === doc.sections.length;

  const toggle = (id: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setChecked(allChecked ? new Set() : new Set(doc.sections.map((s) => s.id)));
  };

  const handleCopy = async () => {
    const ok = await copyText(bundle.markdown);
    if (ok) {
      setCopied(true);
      onToast('导出讲义的 Markdown 已复制到剪贴板');
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      onToast('复制失败，请改用“下载 .md”');
    }
  };

  const handleDownload = () => {
    const names = bundle.selectedSections.map((s) => s.title.replace(/^第.+?节　/, '')).join('-');
    downloadMarkdown(`讲义节选-${names || '未选章节'}.md`, bundle.markdown);
    onToast('已下载独立讲义 Markdown（编号按所选章节重新计算）');
  };

  return (
    <Modal
      title="导出选中章节为独立讲义"
      subtitle="导出视图只按勾选章节重新编号、重排书目；主稿的显示编号与资料表不受影响。"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="export-footer-status">
            已选 {bundle.selectedSections.length} 节 · {bundle.itemCount} 处引用 · {bundle.carried.length} 条资料
            {bundle.missing.length > 0 ? ` · ${bundle.missing.length} 处断链` : ''}
          </span>
          <span className="modal-foot-spacer" />
          <button type="button" className="btn btn-ghost" onClick={handleCopy}>
            {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
            {copied ? '已复制' : '复制 Markdown'}
          </button>
          <button type="button" className="btn btn-primary" onClick={handleDownload} disabled={bundle.selectedSections.length === 0}>
            <IconDownload size={15} /> 下载 .md
          </button>
        </>
      }
    >
      <div className="export-grid">
        <aside className="export-select">
          <div className="export-select-head">
            <span>选择章节</span>
            <button type="button" className="btn btn-link btn-sm" onClick={toggleAll}>
              {allChecked ? '全不选' : '全选'}
            </button>
          </div>
          <ul className="export-section-list">
            {doc.sections.map((s, i) => {
              const count = s.paragraphs.reduce(
                (n, p) => n + p.segments.filter((seg) => seg.kind === 'cite').reduce((m, g) => m + (g.kind === 'cite' ? g.items.length : 0), 0),
                0,
              );
              const isChecked = checked.has(s.id);
              return (
                <li key={s.id}>
                  <label className={`export-section-item${isChecked ? ' is-checked' : ''}`}>
                    <input type="checkbox" checked={isChecked} onChange={() => toggle(s.id)} />
                    <span className="export-section-text">
                      <span className="export-section-title">
                        {i + 1}. {s.title}
                        {s.hidden && <span className="tag tag-hidden">主稿隐藏中</span>}
                      </span>
                      <span className="export-section-count">{count} 处引用</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>

          <div className="export-carry">
            <h4>资料携带情况</h4>
            <div className="carry-block carry-in">
              <div className="carry-title">
                <IconCheck size={14} /> 将带入导出书目（{bundle.carried.length}）
              </div>
              {bundle.carried.length === 0 ? (
                <p className="card-hint">所选章节没有可编号的资料。</p>
              ) : (
                <ul className="carry-list">
                  {bundle.carried.map((c) => (
                    <li key={c.refId}>
                      <span className="carry-num">[{c.number}]</span>
                      <span className="carry-name">
                        《{c.title}》<em>{c.edition}</em>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="carry-block carry-left">
              <div className="carry-title">
                <IconFile size={14} /> 不会带出 / 漏带的资料（{bundle.leftBehind.length}）
              </div>
              {bundle.leftBehind.length === 0 ? (
                <p className="card-hint">主稿资料表中的条目都被所选章节引用，没有漏带。</p>
              ) : (
                <ul className="carry-list">
                  {bundle.leftBehind.map((r) => (
                    <li key={r.id}>
                      <span className="carry-name">
                        《{r.title}》<em>{r.edition}</em>
                        <span className="carry-author"> {r.author}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {bundle.missing.length > 0 && (
              <div className="carry-block carry-missing">
                <div className="carry-title">
                  <IconAlert size={14} /> 导出后仍缺失的引用（{bundle.missing.length}）
                </div>
                <ul className="carry-list">
                  {bundle.missing.map((m) => (
                    <li key={m.item.id}>
                      <span className="carry-name">
                        {m.tombstone ? `《${m.tombstone.title}》` : m.rawRefId}
                        <span className="carry-author">（{m.occurrence.sectionTitle.replace(/^第.+?节　/, '')}）</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </aside>

        <section className="export-preview" aria-label="导出预览">
          {bundle.selectedSections.length === 0 ? (
            <div className="export-empty">
              <IconFile size={28} />
              <p>还没有勾选任何章节。勾选左侧章节后，这里会显示独立编号的导出讲义预览。</p>
            </div>
          ) : (
            <>
              <div className="export-doc-title">
                <h2>讲义节选（独立导出预览）</h2>
                <p>编号按所选章节首次出现顺序重新计算 · 与主稿编号互不影响</p>
              </div>
              {bundle.selectedSections.map((s) => (
                <div className="export-section" key={s.id}>
                  <h3>{s.title}</h3>
                  {s.paragraphs.map((p) => (
                    <p className="export-paragraph" key={p.id}>
                      {p.segments.map((seg) =>
                        seg.kind === 'text' ? (
                          <span key={seg.id}>{seg.text}</span>
                        ) : (
                          <ExportMarker key={seg.id} groupId={seg.id} bundle={bundle} />
                        ),
                      )}
                    </p>
                  ))}
                </div>
              ))}
              <div className="export-bib">
                <h3>参考资料</h3>
                {bundle.carried.length === 0 ? (
                  <p className="card-hint">（所选章节中没有可编号的资料引用。）</p>
                ) : (
                  <ol>
                    {bundle.result.numbered.map((nr) => (
                      <li key={nr.refId}>
                        {nr.entry.author}：《{nr.entry.title}》
                        {nr.entry.edition ? `，${nr.entry.edition}` : ''}。{nr.entry.publisher}，{nr.entry.year}。
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </Modal>
  );
}
