import { useStore } from '../store';
import { SAMPLE_DOCS } from '../samples';
import { scrollToPara } from '../dom';

export function Sidebar() {
  const { state, dispatch } = useStore();
  const { docs, ui } = state;
  const loadable = SAMPLE_DOCS.filter((s) => !docs.some((d) => d.id === s.id));

  return (
    <aside className="sidebar" aria-label="文档与目录">
      <div className="pane-title">已打开的文档</div>
      {docs.map((doc) => {
        const open = ui.openDocIds.includes(doc.id);
        const active = ui.activeDocId === doc.id;
        return (
          <div key={doc.id} className={`toc-doc ${active ? 'active' : ''}`}>
            <div className="toc-doc-head">
              <button
                className="toc-doc-title"
                onClick={() => {
                  dispatch({ type: 'toggleDocOpen', docId: doc.id });
                  if (!open) dispatch({ type: 'setActiveDoc', docId: doc.id });
                }}
                title={open ? '收起' : '展开'}
              >
                {open ? '▾' : '▸'} 《{doc.title}》
                <span className="doc-id">{doc.id}</span>
              </button>
              <button
                className="icon-btn"
                title="关闭文档"
                onClick={() => dispatch({ type: 'removeDoc', docId: doc.id })}
              >
                ×
              </button>
            </div>
            {open &&
              doc.chapters.map((ch) => (
                <div key={ch.id} className="toc-chapter">
                  <div className="toc-chapter-title">
                    {ch.num} {ch.title}
                  </div>
                  {ch.paras.map((p) => {
                    const sel =
                      ui.selected?.docId === doc.id && ui.selected?.paraId === p.id;
                    return (
                      <button
                        key={p.id}
                        className={`toc-para ${sel ? 'selected' : ''}`}
                        onClick={() => {
                          dispatch({ type: 'select', docId: doc.id, paraId: p.id });
                          scrollToPara(doc.id, p.id);
                        }}
                      >
                        {p.id} · {p.text.replace(/\[\[|\]\]/g, '').slice(0, 18)}…
                      </button>
                    );
                  })}
                </div>
              ))}
          </div>
        );
      })}

      {loadable.length > 0 && (
        <>
          <div className="pane-title">可补载的示例文档</div>
          {loadable.map((d) => (
            <button
              key={d.id}
              className="load-btn"
              onClick={() => dispatch({ type: 'addDocs', docs: [d], activate: d.id })}
            >
              + 载入《{d.title}》({d.id})
            </button>
          ))}
          <div className="hint">补载后,指向它的失效链接会就地重查。</div>
        </>
      )}
    </aside>
  );
}
