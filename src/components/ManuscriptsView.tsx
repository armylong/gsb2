import { claims, manuscripts, recordName, records, sentences } from '../data';

interface Props {
  selectedClaimId: string | null;
  onSelectClaim: (id: string) => void;
}

/** 左栏：逐份稿子看它说了什么——人物叫法 + 逐句原文，句子的关系标注可点 */
export function ManuscriptsView({ selectedClaimId, onSelectClaim }: Props) {
  return (
    <div>
      {manuscripts.map((m) => {
        const recs = records.filter((r) => r.manuscriptId === m.id);
        const sents = sentences.filter((s) => s.manuscriptId === m.id);
        return (
          <section key={m.id} className="manuscript">
            <h3>{m.title}</h3>
            <div className="manu-people">
              <h4>人物与叫法</h4>
              <ul>
                {recs.map((r) => (
                  <li key={r.id}>
                    <strong>{r.name}</strong>
                    {r.unnamed && <span className="tag tag-gray">未具名</span>}
                    {r.aliases.length > 0 && <span className="aliases">也叫：{r.aliases.join('、')}</span>}
                  </li>
                ))}
              </ul>
            </div>
            <div className="manu-sentences">
              <h4>逐句</h4>
              {sents.map((s) => {
                const sClaims = s.claimIds.map((id) => claims.find((c) => c.id === id)!);
                const highlighted = s.claimIds.includes(selectedClaimId ?? '');
                return (
                  <div key={s.id} id={`sent-${s.id}`} className={highlighted ? 'sentence highlighted' : 'sentence'}>
                    <p className="sentence-text">{s.text}</p>
                    {s.note && <p className="sentence-note">{s.note}</p>}
                    {sClaims.length > 0 && (
                      <div className="claim-chips">
                        {sClaims.map((c) => (
                          <button
                            key={c.id}
                            className={c.id === selectedClaimId ? 'chip chip-on' : 'chip'}
                            onClick={() => onSelectClaim(c.id)}
                          >
                            {c.type === 'parent' ? '亲子' : '伴侣'}：{recordName(c.subject)}
                            {c.type === 'parent' ? ' → ' : ' — '}
                            {recordName(c.object)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
