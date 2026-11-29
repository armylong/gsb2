import { useMemo } from 'react';
import type { Doc, LinkOcc } from '../types';
import { statusLabel } from '../links';
import { useStore } from '../store';
import { scrollToPara } from '../dom';

const LINK_SPLIT = /(\[\[[^\[\]]+\]\])/g;

export function DocView({ linksByPara }: { linksByPara: Map<string, LinkOcc[]> }) {
  const { state, dispatch } = useStore();
  const { docs, ui } = state;
  const doc: Doc | undefined = docs.find((d) => d.id === ui.activeDocId);

  const firstParaOfChapter = useMemo(() => {
    const m = new Map<string, string>(); // `${docId}/${chapterId}` -> first paraId
    for (const d of docs)
      for (const c of d.chapters) if (c.paras[0]) m.set(`${d.id}/${c.id}`, c.paras[0].id);
    return m;
  }, [docs]);

  if (!doc) return <main className="docview empty">没有打开的文档。从左侧载入或导入一个。</main>;

  const follow = (occ: LinkOcc) => {
    if (occ.status.kind !== 'ok') {
      dispatch({ type: 'select', docId: occ.docId, paraId: occ.paraId });
      return; // 失效链接:选中所在段落,右侧显示原因
    }
    const s = occ.status;
    const paraId = s.paraId ?? firstParaOfChapter.get(`${s.docId}/${s.chapterId}`);
    if (!paraId) return;
    dispatch({ type: 'select', docId: s.docId, paraId });
    scrollToPara(s.docId, paraId);
  };

  return (
    <main className="docview" aria-label="文档内容">
      <h1 className="doc-title">《{doc.title}》</h1>
      {doc.chapters.map((ch) => (
        <section key={ch.id}>
          <h2 className="chapter-title">
            <span className="chapter-num">{ch.num}</span> {ch.title}
            <span className="chapter-loc">
              《{doc.title}》{ch.num}
            </span>
          </h2>
          {ch.paras.map((p) => {
            const selected = ui.selected?.docId === doc.id && ui.selected?.paraId === p.id;
            const occs = linksByPara.get(`${doc.id}/${p.id}`) ?? [];
            let linkIdx = -1;
            const parts = p.text.split(LINK_SPLIT);
            return (
              <p
                key={p.id}
                id={`para-${doc.id}-${p.id}`}
                className={`para ${selected ? 'selected' : ''}`}
                onClick={() => dispatch({ type: 'select', docId: doc.id, paraId: p.id })}
              >
                <span className="para-id">{p.id}</span>
                {parts.map((part, i) => {
                  if (!part.startsWith('[[')) return <span key={i}>{part}</span>;
                  linkIdx += 1;
                  const occ = occs[linkIdx];
                  if (!occ) return <span key={i}>{part}</span>;
                  const broken = occ.status.kind !== 'ok';
                  return (
                    <a
                      key={i}
                      role="link"
                      tabIndex={0}
                      className={`link st-${occ.status.kind}`}
                      title={`${occ.raw} — ${statusLabel(occ.status)}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        follow(occ);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.stopPropagation();
                          follow(occ);
                        }
                      }}
                    >
                      {occ.display}
                      {broken && <sup className="broken-mark">!</sup>}
                    </a>
                  );
                })}
                {occs.some((o) => o.status.kind !== 'ok') && (
                  <span className="para-flag" title="本段含失效链接">
                    ⚠
                  </span>
                )}
              </p>
            );
          })}
        </section>
      ))}
    </main>
  );
}
