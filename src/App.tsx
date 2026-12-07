import { useEffect, useMemo, useState } from 'react';
import { claims, disputes, manuTag, recordName, records } from './data';
import {
  DisputeState,
  Edge,
  Merge,
  ReviewItem,
  buildGroups,
  claimProse,
  claimStatusMap,
  findCycle,
  groupLabel,
} from './model';
import { GraphView } from './components/GraphView';
import { ManuscriptsView } from './components/ManuscriptsView';
import { CasesPanel, DisputePanel, MergePanel, PathPanel, ReviewPanel } from './components/Panels';

type View = 'all' | 'A' | 'B';

export default function App() {
  const [merges, setMerges] = useState<Merge[]>([]);
  const [disputeState, setDisputeState] = useState<Record<string, DisputeState>>(() =>
    Object.fromEntries(disputes.map((d) => [d.id, { choice: 'undecided' as const, duringMergeIds: [] }]))
  );
  const [reviewItems, setReviewItems] = useState<ReviewItem[]>([]);
  const [view, setView] = useState<View>('all');
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null);
  const [mergeMsg, setMergeMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const groups = useMemo(() => buildGroups(records, merges), [merges]);
  const status = useMemo(() => claimStatusMap(claims, disputes, disputeState), [disputeState]);

  // 图上要画的边：合看视图 = 正在采信的事实（暂不定的分歧以虚线保留）；
  // 单稿视图 = 该份稿子自己说了什么（不管采信状态）。
  const edges: Edge[] = useMemo(() => {
    const out: Edge[] = [];
    for (const c of claims) {
      const st = status.get(c.id)!;
      if (view === 'all') {
        if (st === 'rejected') continue;
        out.push({
          claim: c,
          from: groups.rootOf.get(c.subject)!,
          to: groups.rootOf.get(c.object)!,
          status: st === 'undecided' ? 'undecided' : 'trusted',
        });
      } else if (c.manuscriptId === view) {
        out.push({
          claim: c,
          from: groups.rootOf.get(c.subject)!,
          to: groups.rootOf.get(c.object)!,
          status: st === 'trusted' ? 'trusted' : 'undecided',
        });
      }
    }
    return out;
  }, [groups, status, view]);

  // 寻路只用正在采信的事实，与单稿/合看视图无关
  const trustedEdges = useMemo(
    () =>
      claims
        .filter((c) => status.get(c.id) === 'trusted')
        .map((c) => ({
          claim: c,
          from: groups.rootOf.get(c.subject)!,
          to: groups.rootOf.get(c.object)!,
          status: 'trusted' as const,
        })),
    [groups, status]
  );

  // 点击连线 / 句子上的关系标注时，把对应句子滚动到可见位置
  useEffect(() => {
    if (!selectedClaimId) return;
    const c = claims.find((x) => x.id === selectedClaimId);
    if (!c) return;
    document.getElementById(`sent-${c.sentenceId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [selectedClaimId]);

  const tryMerge = (a: string, b: string) => {
    if (a === b) {
      setMergeMsg({ kind: 'err', text: '请选择两条不同的记录。' });
      return;
    }
    if (groups.rootOf.get(a) === groups.rootOf.get(b)) {
      setMergeMsg({ kind: 'err', text: '这两条记录已经在同一人名下了。' });
      return;
    }
    const candidate: Merge = { id: `m${Date.now()}`, a, b, active: true };
    const g2 = buildGroups(records, [...merges, candidate]);
    const es = claims
      .filter((c) => status.get(c.id) === 'trusted')
      .map((c) => ({ claim: c, from: g2.rootOf.get(c.subject)!, to: g2.rootOf.get(c.object)! }));
    const self = es.find((e) => e.from === e.to);
    if (self) {
      setMergeMsg({
        kind: 'err',
        text: `不能合并：「${claimProse(self.claim, g2, records)}」会把一个人连到自己身上。已保留原来的关系图。`,
      });
      return;
    }
    const cycle = findCycle(
      [...g2.members.keys()],
      es.filter((e) => e.claim.type === 'parent')
    );
    if (cycle) {
      const names = cycle.map((id) => groupLabel(records, g2.members.get(id)!)).join(' →亲子→ ');
      setMergeMsg({
        kind: 'err',
        text: `不能合并：会出现循环 ${names}，等于把一个人认成自己的祖辈。已保留原来的关系图。`,
      });
      return;
    }
    setMerges([...merges, candidate]);
    setMergeMsg({ kind: 'ok', text: `已把「${recordName(a)}」与「${recordName(b)}」认作同一人，关系图已按合并后的事实重排。` });
  };

  const unmerge = (id: string) => {
    const m = merges.find((x) => x.id === id);
    if (!m) return;
    setMerges(merges.map((x) => (x.id === id ? { ...x, active: false } : x)));
    const next = { ...disputeState };
    const newItems: ReviewItem[] = [];
    for (const d of disputes) {
      const st = next[d.id];
      if (st && st.choice !== 'undecided' && st.duringMergeIds.includes(id)) {
        next[d.id] = { choice: 'undecided', duringMergeIds: st.duringMergeIds.filter((x) => x !== id) };
        newItems.push({
          id: `r${Date.now()}-${d.id}`,
          done: false,
          text: `分歧「${d.description}」曾在合并「${recordName(m.a)}＝${recordName(m.b)}」期间定为「${
            st.choice === 0 ? '采信甲稿' : '采信乙稿'
          }」，拆开后已重置为暂时不定，请复核。`,
        });
      }
    }
    setDisputeState(next);
    if (newItems.length) setReviewItems([...reviewItems, ...newItems]);
    setMergeMsg({
      kind: 'ok',
      text: newItems.length
        ? `已拆开「${recordName(m.a)}」与「${recordName(m.b)}」，其余改动保留；有 ${newItems.length} 项需要复核，见右下「需要复核」。`
        : `已拆开「${recordName(m.a)}」与「${recordName(m.b)}」，其余改动保留，没有产生需要复核的项。`,
    });
  };

  const chooseDispute = (disputeId: string, choice: 'undecided' | 0 | 1) => {
    setDisputeState({
      ...disputeState,
      [disputeId]: { choice, duringMergeIds: merges.filter((m) => m.active).map((m) => m.id) },
    });
  };

  return (
    <div className="app">
      <header>
        <h1>虚构家族采访 · 关系校对</h1>
        <p className="sub">社区写作课用。所有人物与情节均为虚构样稿，数据只在浏览器本地处理。</p>
        <div className="view-switch">
          <span>视图：</span>
          <button className={view === 'all' ? 'on' : ''} onClick={() => setView('all')}>
            两份合看（正在采信的事实）
          </button>
          <button className={view === 'A' ? 'on' : ''} onClick={() => setView('A')}>
            仅甲稿
          </button>
          <button className={view === 'B' ? 'on' : ''} onClick={() => setView('B')}>
            仅乙稿
          </button>
        </div>
      </header>
      <div className="layout">
        <div className="col col-left">
          <ManuscriptsView selectedClaimId={selectedClaimId} onSelectClaim={setSelectedClaimId} />
        </div>
        <div className="col col-center">
          <h2>{view === 'all' ? '合在一起的关系图' : `只看${manuTag(view)}的说法`}</h2>
          <GraphView groups={groups} edges={edges} selectedClaimId={selectedClaimId} onSelectClaim={setSelectedClaimId} />
          <section className="panel facts">
            <h3>{view === 'all' ? '当前正在采信的事实' : `${manuTag(view)}自己所说的事实`}</h3>
            {edges.length === 0 ? (
              <p className="msg">当前视图下没有可列出的事实。</p>
            ) : (
              <ul>
                {edges.map((e) => (
                  <li
                    key={e.claim.id}
                    className={e.claim.id === selectedClaimId ? 'fact fact-on' : 'fact'}
                    onClick={() => setSelectedClaimId(e.claim.id)}
                  >
                    {claimProse(e.claim, groups, records)}
                    <span className={e.claim.manuscriptId === 'A' ? 'tag tag-a' : 'tag tag-b'}>
                      {manuTag(e.claim.manuscriptId)}
                    </span>
                    {e.status === 'undecided' && <span className="tag tag-gray">暂不定</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <div className="col col-right">
          <MergePanel groups={groups} merges={merges} message={mergeMsg} onTryMerge={tryMerge} onUnmerge={unmerge} />
          <DisputePanel groups={groups} disputeState={disputeState} merges={merges} onChoose={chooseDispute} />
          <PathPanel groups={groups} trustedEdges={trustedEdges} />
          <ReviewPanel items={reviewItems} onDone={(id) => setReviewItems(reviewItems.map((i) => (i.id === id ? { ...i, done: true } : i)))} />
          <CasesPanel />
        </div>
      </div>
    </div>
  );
}
