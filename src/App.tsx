import { useMemo, useState } from 'react';
import { compareTexts, CompareResult, Hunk, PairView } from './lib/align';
import { AppliedDecisions, applyDecisions, Decision, fingerprint } from './lib/decisions';
import { SAMPLES } from './lib/samples';
import { Token } from './lib/tokenize';

let uid = 1;

function joinTokens(ts: Token[]): string {
  let s = '';
  for (const t of ts) {
    if (s && /^[A-Za-z0-9]/.test(t.text) && /[A-Za-z0-9]$/.test(s)) s += ' ';
    s += t.text;
  }
  return s;
}

const KIND_LABEL: Record<Hunk['kind'], string> = {
  replace: '字词不同',
  'delete-sentence': '仅甲稿有(乙漏抄?)',
  'insert-sentence': '仅乙稿有(乙多抄?)',
  merged: '一笔遗漏',
};

function posLabel(h: Hunk): string {
  const seg: string[] = [];
  if (h.aSent != null) seg.push(`甲${h.aSent + 1}句` + (h.aPos ? `·第${h.aPos}词` : ''));
  if (h.bSent != null) seg.push(`乙${h.bSent + 1}句` + (h.bPos ? `·第${h.bPos}词` : ''));
  return seg.join(' ↔ ');
}

export default function App() {
  const [sampleIdx, setSampleIdx] = useState(0);
  const [textA, setTextA] = useState(SAMPLES[0].a);
  const [textB, setTextB] = useState(SAMPLES[0].b);
  const [mode, setMode] = useState<'word' | 'sentence'>('word');
  const [ignore, setIgnore] = useState(true);
  const [ties, setTies] = useState<Record<string, 'del' | 'ins'>>({});
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [tab, setTab] = useState<'edit' | 'sheet'>('edit');
  const [rawOpen, setRawOpen] = useState<Record<string, boolean>>({});

  const cmp = useMemo(() => compareTexts(textA, textB, ignore, ties), [textA, textB, ignore, ties]);
  const applied = useMemo(() => applyDecisions(cmp.hunks, decisions), [cmp, decisions]);

  const acceptedTok = useMemo(() => {
    const s = new Set<Token>();
    for (const h of applied.hunks)
      if (h.accepted) {
        h.aTokens.forEach((t) => s.add(t));
        h.bTokens.forEach((t) => s.add(t));
      }
    return s;
  }, [applied]);
  const mergedTok = useMemo(() => {
    const s = new Set<Token>();
    for (const h of applied.hunks)
      if (h.kind === 'merged') {
        h.aTokens.forEach((t) => s.add(t));
        h.bTokens.forEach((t) => s.add(t));
      }
    return s;
  }, [applied]);

  const open = applied.hunks.filter((h) => !h.accepted && h.kind !== 'merged');
  const accepted = applied.hunks.filter((h) => h.accepted);
  const merged = applied.hunks.filter((h) => h.kind === 'merged');
  const changedSentences = cmp.pairs.filter((p) => p.pair.kind !== 'equal').length;

  const loadSample = (i: number) => {
    setSampleIdx(i);
    setTextA(SAMPLES[i].a);
    setTextB(SAMPLES[i].b);
    setDecisions([]);
    setTies({});
  };

  const accept = (h: Hunk) =>
    setDecisions((ds) => [
      ...ds,
      {
        id: 'd' + uid++,
        kind: 'accept',
        fingerprint: fingerprint(h.aTokens, h.bTokens),
        aText: joinTokens(h.aTokens) || '(空)',
        bText: joinTokens(h.bTokens) || '(空)',
      },
    ]);

  const mergeNext = (idx: number) => {
    const h1 = applied.hunks[idx];
    const h2 = applied.hunks[idx + 1];
    if (!h1 || !h2 || h1.kind === 'merged' || h2.kind === 'merged') return;
    setDecisions((ds) => [
      ...ds,
      {
        id: 'd' + uid++,
        kind: 'merge',
        fingerprint: fingerprint(
          [...h1.aTokens, ...h2.aTokens],
          [...h1.bTokens, ...h2.bTokens],
        ),
        aText: [joinTokens(h1.aTokens), joinTokens(h2.aTokens)].filter(Boolean).join(' … ') || '(空)',
        bText: [joinTokens(h1.bTokens), joinTokens(h2.bTokens)].filter(Boolean).join(' … ') || '(空)',
      },
    ]);
  };

  const revoke = (id: string) => setDecisions((ds) => ds.filter((d) => d.id !== id));

  return (
    <div className="app">
      <header>
        <h1>校刊抄稿核对</h1>
        <nav>
          <button className={tab === 'edit' ? 'on' : ''} onClick={() => setTab('edit')}>
            校对
          </button>
          <button className={tab === 'sheet' ? 'on' : ''} onClick={() => setTab('sheet')}>
            复核单
          </button>
        </nav>
      </header>

      {tab === 'edit' ? (
        <main>
          <section className="samples">
            <span>示例:</span>
            {SAMPLES.map((s, i) => (
              <button key={s.name} className={i === sampleIdx ? 'on' : ''} onClick={() => loadSample(i)}>
                {s.name}
              </button>
            ))}
            <span className="note">{SAMPLES[sampleIdx].note}</span>
          </section>

          <section className="inputs">
            <label>
              抄稿甲
              <textarea value={textA} onChange={(e) => setTextA(e.target.value)} rows={5} />
            </label>
            <label>
              抄稿乙
              <textarea value={textB} onChange={(e) => setTextB(e.target.value)} rows={5} />
            </label>
          </section>

          <section className="opts">
            <label>
              比较方式:
              <button className={mode === 'sentence' ? 'on' : ''} onClick={() => setMode('sentence')}>
                按句
              </button>
              <button className={mode === 'word' ? 'on' : ''} onClick={() => setMode('word')}>
                按词
              </button>
            </label>
            <label>
              <input type="checkbox" checked={ignore} onChange={(e) => setIgnore(e.target.checked)} />
              忽略空格和常用标点
            </label>
            <span className="stats">
              {mode === 'word'
                ? `分歧 ${open.length} 处`
                : `有差异的句子 ${changedSentences} 句`}
              {accepted.length > 0 && ` · 可接受 ${accepted.length}`}
              {merged.length > 0 && ` · 一笔遗漏 ${merged.length}`}
              {applied.pending.length > 0 && ` · 待重新确认 ${applied.pending.length}`}
            </span>
          </section>

          <div className="cols">
            <section className="pairs">
              <h2>逐句对照</h2>
              {cmp.pairs.map((pv, i) => (
                <PairRow
                  key={i}
                  pv={pv}
                  cmp={cmp}
                  mode={mode}
                  acceptedTok={acceptedTok}
                  mergedTok={mergedTok}
                  tie={ties[pv.pairKey] ?? 'del'}
                  onTie={(t) => setTies((s) => ({ ...s, [pv.pairKey]: t }))}
                />
              ))}
              {cmp.pairs.length === 0 && <p className="dim">两稿皆空。</p>}
            </section>

            <section className="hunks">
              <h2>分歧与决定</h2>
              {applied.hunks.length === 0 && <p className="dim">按当前规则没有发现分歧。</p>}
              {applied.hunks.map((h, idx) => (
                <div key={h.id} className={`hunk ${h.accepted ? 'acc' : ''} ${h.kind === 'merged' ? 'mrg' : ''}`}>
                  <div className="hhead">
                    <b>#{idx + 1}</b> <span className="pos">{posLabel(h)}</span>{' '}
                    <span className="kind">{KIND_LABEL[h.kind]}</span>
                    {h.accepted && <span className="tag ok">已接受</span>}
                  </div>
                  <div className="hbody">
                    <div>
                      <em>甲</em> {joinTokens(h.aTokens) || <span className="dim">(无)</span>}
                    </div>
                    <div>
                      <em>乙</em> {joinTokens(h.bTokens) || <span className="dim">(无)</span>}
                    </div>
                    {h.children && (
                      <div className="dim small">
                        含 {h.children.length} 处:{' '}
                        {h.children.map((c) => `${joinTokens(c.aTokens) || '∅'}→${joinTokens(c.bTokens) || '∅'}`).join('; ')}
                      </div>
                    )}
                    <button
                      className="link"
                      onClick={() => setRawOpen((s) => ({ ...s, [h.id]: !s[h.id] }))}
                    >
                      {rawOpen[h.id] ? '收起原文' : '看两边原来的字'}
                    </button>
                    {rawOpen[h.id] && (
                      <div className="raw">
                        <div>
                          <em>甲原文</em> {h.aRaw || <span className="dim">(无)</span>}
                        </div>
                        <div>
                          <em>乙原文</em> {h.bRaw || <span className="dim">(无)</span>}
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="hact">
                    {!h.accepted && h.kind !== 'merged' && (
                      <>
                        <button onClick={() => accept(h)}>标为可接受的写法</button>
                        {idx + 1 < applied.hunks.length &&
                          applied.hunks[idx + 1].kind !== 'merged' &&
                          !applied.hunks[idx + 1].accepted && (
                            <button onClick={() => mergeNext(idx)}>与下一处并为一笔遗漏</button>
                          )}
                      </>
                    )}
                    {h.decisionId && <button onClick={() => revoke(h.decisionId!)}>撤销此决定</button>}
                  </div>
                </div>
              ))}

              {applied.pending.length > 0 && (
                <div className="pending">
                  <h3>待重新确认(原稿改动后放不回去的决定)</h3>
                  {applied.pending.map((d) => (
                    <div key={d.id} className="hunk pend">
                      <div className="hhead">
                        <span className="kind">{d.kind === 'accept' ? '可接受写法' : '一笔遗漏'}</span>
                      </div>
                      <div className="hbody">
                        <div>
                          <em>甲</em> {d.aText}
                        </div>
                        <div>
                          <em>乙</em> {d.bText}
                        </div>
                        <div className="dim small">原稿改回相应内容后会自动归位; 也可以撤销。</div>
                      </div>
                      <div className="hact">
                        <button onClick={() => revoke(d.id)}>撤销</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </main>
      ) : (
        <Sheet cmp={cmp} applied={applied} ignore={ignore} />
      )}
    </div>
  );
}

function PairRow(props: {
  pv: PairView;
  cmp: CompareResult;
  mode: 'word' | 'sentence';
  acceptedTok: Set<Token>;
  mergedTok: Set<Token>;
  tie: 'del' | 'ins';
  onTie: (t: 'del' | 'ins') => void;
}) {
  const { pv, cmp, mode, acceptedTok, mergedTok, tie, onTie } = props;
  const { pair } = pv;
  const numA = pair.a != null ? pair.a + 1 : '—';
  const numB = pair.b != null ? pair.b + 1 : '—';

  const clsFor = (t: Token, base: string) =>
    acceptedTok.has(t) ? 'tok ok' : mergedTok.has(t) ? 'tok mg' : `tok ${base}`;

  let body;
  if (pair.kind === 'equal') {
    body = <div className="line dim">{cmp.sentsA[pair.a!].text}</div>;
  } else if (mode === 'sentence' || pv.ops === null) {
    const ta = pair.a != null ? cmp.sentsA[pair.a].text : '';
    const tb = pair.b != null ? cmp.sentsB[pair.b].text : '';
    body = (
      <>
        <div className="line">
          <em>甲</em>{' '}
          {ta ? <span className={pair.kind === 'deleted' ? 'tok del' : 'tok chg'}>{ta}</span> : <span className="dim">(缺)</span>}
        </div>
        <div className="line">
          <em>乙</em>{' '}
          {tb ? <span className={pair.kind === 'inserted' ? 'tok ins' : 'tok chg'}>{tb}</span> : <span className="dim">(缺)</span>}
        </div>
      </>
    );
  } else {
    const aSpans: React.ReactNode[] = [];
    const bSpans: React.ReactNode[] = [];
    pv.ops.forEach((op, k) => {
      if (op.type === 'eq') {
        aSpans.push(<span key={k}>{pv.fa[op.ai!].text}</span>);
        bSpans.push(<span key={k}>{pv.fb[op.bi!].text}</span>);
      } else if (op.type === 'del') {
        const t = pv.fa[op.ai!];
        aSpans.push(
          <span key={k} className={clsFor(t, 'del')}>
            {t.text}
          </span>,
        );
      } else {
        const t = pv.fb[op.bi!];
        bSpans.push(
          <span key={k} className={clsFor(t, 'ins')}>
            {t.text}
          </span>,
        );
      }
    });
    body = (
      <>
        <div className="line">
          <em>甲</em> {aSpans}
        </div>
        <div className="line">
          <em>乙</em> {bSpans}
        </div>
      </>
    );
  }

  return (
    <div className={`pair ${pair.kind}`}>
      <div className="nums">
        <span>甲{numA}</span>
        <span>乙{numB}</span>
      </div>
      <div className="pbody">
        {body}
        {pv.altAvailable && mode === 'word' && (
          <div className="alt">
            相同词离得近, 有多种对法:
            <button className={tie === 'del' ? 'on' : ''} onClick={() => onTie('del')}>
              对法一
            </button>
            <button className={tie === 'ins' ? 'on' : ''} onClick={() => onTie('ins')}>
              对法二
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Sheet({
  cmp,
  applied,
  ignore,
}: {
  cmp: CompareResult;
  applied: AppliedDecisions;
  ignore: boolean;
}) {
  const open = applied.hunks.filter((h) => !h.accepted && h.kind !== 'merged');
  const accepted = applied.hunks.filter((h) => h.accepted);
  const merged = applied.hunks.filter((h) => h.kind === 'merged');
  const today = new Date().toLocaleDateString('zh-CN');

  const Row = ({ h, i }: { h: Hunk; i: number }) => (
    <tr>
      <td>{i + 1}</td>
      <td>{posLabel(h)}</td>
      <td>{KIND_LABEL[h.kind]}</td>
      <td>{joinTokens(h.aTokens) || '(无)'}</td>
      <td>{joinTokens(h.bTokens) || '(无)'}</td>
    </tr>
  );

  return (
    <main className="sheet">
      <div className="sheet-head">
        <h2>抄稿核对 · 复核单</h2>
        <button onClick={() => window.print()}>打印</button>
      </div>
      <p>
        日期: {today} · 共 {cmp.sentsA.length} / {cmp.sentsB.length} 句 · 比较规则:{' '}
        {ignore ? '忽略空格和常用标点' : '逐字(含空格标点)'} · 保留分歧 {open.length} 处 · 已接受{' '}
        {accepted.length} 处 · 一笔遗漏 {merged.length} 笔
      </p>

      <h3>一、保留的分歧</h3>
      {open.length === 0 ? (
        <p>无。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>稿件位置</th>
              <th>类型</th>
              <th>甲稿</th>
              <th>乙稿</th>
            </tr>
          </thead>
          <tbody>
            {open.map((h, i) => (
              <Row key={h.id} h={h} i={i} />
            ))}
          </tbody>
        </table>
      )}

      <h3>二、已接受的写法</h3>
      {accepted.length === 0 ? (
        <p>无。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>稿件位置</th>
              <th>类型</th>
              <th>甲稿</th>
              <th>乙稿</th>
            </tr>
          </thead>
          <tbody>
            {accepted.map((h, i) => (
              <Row key={h.id} h={h} i={i} />
            ))}
          </tbody>
        </table>
      )}

      <h3>三、并为一笔的遗漏</h3>
      {merged.length === 0 ? (
        <p>无。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>稿件位置</th>
              <th>含几处</th>
              <th>甲稿</th>
              <th>乙稿</th>
            </tr>
          </thead>
          <tbody>
            {merged.map((h, i) => (
              <tr key={h.id}>
                <td>{i + 1}</td>
                <td>{posLabel(h)}</td>
                <td>{h.children?.length ?? 0}</td>
                <td>{joinTokens(h.aTokens) || '(无)'}</td>
                <td>{joinTokens(h.bTokens) || '(无)'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {applied.pending.length > 0 && (
        <>
          <h3>四、待重新确认的决定</h3>
          <ul>
            {applied.pending.map((d) => (
              <li key={d.id}>
                [{d.kind === 'accept' ? '可接受写法' : '一笔遗漏'}] 甲「{d.aText}」/ 乙「{d.bText}」
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
