import type { LinkOcc } from '../types';
import { chapterLabel, incomingTo, locatePara, paraLocLabel, statusLabel } from '../links';
import { useStore } from '../store';
import { scrollToPara } from '../dom';

export function LinkPanel({ allLinks }: { allLinks: LinkOcc[] }) {
  const { state, dispatch } = useStore();
  const { docs, ui } = state;
  const sel = ui.selected;

  if (!sel) return <aside className="linkpanel empty">未选中段落</aside>;
  const doc = docs.find((d) => d.id === sel.docId);
  const loc = doc ? locatePara(doc, sel.paraId) : undefined;
  if (!doc || !loc) return <aside className="linkpanel empty">未选中段落</aside>;

  const outgoing = allLinks.filter((l) => l.docId === sel.docId && l.paraId === sel.paraId);
  const incoming = incomingTo(allLinks, docs, sel.docId, sel.paraId);

  const jump = (docId: string, paraId: string) => {
    dispatch({ type: 'select', docId, paraId });
    scrollToPara(docId, paraId);
  };

  const jumpToStatus = (l: LinkOcc) => {
    if (l.status.kind !== 'ok') return;
    const s = l.status;
    const targetDoc = docs.find((d) => d.id === s.docId);
    const ch = targetDoc?.chapters.find((c) => c.id === s.chapterId);
    const paraId = s.paraId ?? ch?.paras[0]?.id;
    if (paraId) jump(s.docId, paraId);
  };

  return (
    <aside className="linkpanel" aria-label="出链与入链">
      <div className="pane-title">当前段落</div>
      <div className="loc">
        《{doc.title}》{loc.chapter.num} {loc.chapter.title} · {loc.para.id}
      </div>

      <div className="pane-title">出链({outgoing.length})</div>
      {outgoing.length === 0 && <div className="hint">本段没有引用。</div>}
      {outgoing.map((l, i) => (
        <div key={i} className={`link-row st-${l.status.kind}`}>
          <button className="link-jump" onClick={() => jumpToStatus(l)} disabled={l.status.kind !== 'ok'}>
            {l.display}
          </button>
          <div className="link-meta">
            <code>{l.raw}</code>
            <span className={`badge st-${l.status.kind}`}>{statusLabel(l.status)}</span>
            {l.status.kind === 'ok' && (
              <span className="target">{chapterLabel(docs, l.status.docId, l.status.chapterId)}</span>
            )}
            {l.status.kind === 'ambiguous' &&
              l.status.matches.map((m, j) => (
                <button key={j} className="candidate" onClick={() => {
                  const d = docs.find((x) => x.id === m.docId);
                  const c = d?.chapters.find((x) => x.id === m.chapterId);
                  const pid = c?.paras[0]?.id;
                  if (pid) jump(m.docId, pid);
                }}>
                  → {chapterLabel(docs, m.docId, m.chapterId)}
                </button>
              ))}
          </div>
        </div>
      ))}

      <div className="pane-title">入链({incoming.length})</div>
      {incoming.length === 0 && <div className="hint">没有别处引用本段。</div>}
      {incoming.map((l, i) => (
        <div key={i} className="link-row">
          <button className="link-jump" onClick={() => jump(l.docId, l.paraId)}>
            ← {paraLocLabel(docs, l.docId, l.paraId)} · {l.paraId}
          </button>
          <div className="link-meta">
            <code>{l.raw}</code>
          </div>
        </div>
      ))}
    </aside>
  );
}
