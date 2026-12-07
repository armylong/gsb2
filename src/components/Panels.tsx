import { useEffect, useMemo, useState } from 'react';
import { claimById, disputes, manuTag, recordName, records } from '../data';
import {
  DisputeState,
  Edge,
  Groups,
  Merge,
  ReviewItem,
  claimProse,
  findPaths,
  groupLabel,
} from '../model';

/* ---------------- 合并面板 ---------------- */

interface MergePanelProps {
  groups: Groups;
  merges: Merge[];
  message: { kind: 'ok' | 'err'; text: string } | null;
  onTryMerge: (a: string, b: string) => void;
  onUnmerge: (id: string) => void;
}

export function MergePanel({ groups, merges, message, onTryMerge, onUnmerge }: MergePanelProps) {
  const [selA, setSelA] = useState('A:xb');
  const [selB, setSelB] = useState('B:na');
  const active = merges.filter((m) => m.active);
  const inactive = merges.filter((m) => !m.active);
  return (
    <section className="panel">
      <h3>认作同一人</h3>
      <p className="hint">把两份稿子中疑似同一人的两条记录暂时合并，确认后再看合在一起的关系图。</p>
      <div className="merge-form">
        <select value={selA} onChange={(e) => setSelA(e.target.value)}>
          {(['A', 'B'] as const).map((mid) => (
            <optgroup key={mid} label={manuTag(mid)}>
              {records
                .filter((r) => r.manuscriptId === mid)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.unnamed ? '（未具名）' : ''}
                    {r.aliases.length ? `（也叫 ${r.aliases.join('、')}）` : ''}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <span className="merge-eq">＝</span>
        <select value={selB} onChange={(e) => setSelB(e.target.value)}>
          {(['A', 'B'] as const).map((mid) => (
            <optgroup key={mid} label={manuTag(mid)}>
              {records
                .filter((r) => r.manuscriptId === mid)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.unnamed ? '（未具名）' : ''}
                    {r.aliases.length ? `（也叫 ${r.aliases.join('、')}）` : ''}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <button className="btn" onClick={() => onTryMerge(selA, selB)}>
          尝试合并
        </button>
      </div>
      {message && <p className={message.kind === 'err' ? 'msg msg-err' : 'msg msg-ok'}>{message.text}</p>}
      {active.length > 0 && (
        <div className="merge-list">
          <h4>当前已合并</h4>
          <ul>
            {active.map((m) => (
              <li key={m.id}>
                <span>
                  {recordName(m.a)} ＝ {recordName(m.b)}
                  <em className="tag tag-green">
                    现在显示为「{groupLabel(records, groups.members.get(groups.rootOf.get(m.a)!)!)}」
                  </em>
                </span>
                <button className="btn btn-small" onClick={() => onUnmerge(m.id)}>
                  拆开
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {inactive.length > 0 && (
        <div className="merge-list">
          <h4>已拆开的</h4>
          <ul className="merge-inactive">
            {inactive.map((m) => (
              <li key={m.id}>
                {recordName(m.a)} ＝ {recordName(m.b)}（已拆开）
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/* ---------------- 分歧面板 ---------------- */

interface DisputePanelProps {
  groups: Groups;
  disputeState: Record<string, DisputeState>;
  merges: Merge[];
  onChoose: (disputeId: string, choice: 'undecided' | 0 | 1) => void;
}

export function DisputePanel({ groups, disputeState, merges, onChoose }: DisputePanelProps) {
  return (
    <section className="panel">
      <h3>两份稿说法不一致</h3>
      <p className="hint">两种说法都保留；选择先采信哪一份，或暂时不定。切换后关系图与下方说明会一起改用同一组正在采信的事实。</p>
      {disputes.map((d) => {
        const st = disputeState[d.id];
        const opts = d.claimIds.map((cid) => claimById(cid));
        const duringActive = st.duringMergeIds.filter((id) => merges.some((m) => m.id === id && m.active));
        return (
          <div key={d.id} className="dispute">
            <p className="dispute-title">
              {d.description}
              <span className={st.choice === 'undecided' ? 'tag tag-gray' : 'tag tag-green'}>
                {st.choice === 'undecided' ? '暂时不定' : st.choice === 0 ? '采信甲稿' : '采信乙稿'}
              </span>
            </p>
            {opts.map((c, i) => (
              <label key={c.id} className="radio">
                <input
                  type="radio"
                  name={`d-${d.id}`}
                  checked={st.choice === i}
                  onChange={() => onChoose(d.id, i as 0 | 1)}
                />
                采信{manuTag(c.manuscriptId)}：{claimProse(c, groups, records)}
              </label>
            ))}
            <label className="radio">
              <input
                type="radio"
                name={`d-${d.id}`}
                checked={st.choice === 'undecided'}
                onChange={() => onChoose(d.id, 'undecided')}
              />
              暂时不定（两种说法都不采信，图上以虚线保留）
            </label>
            {duringActive.length > 0 && (
              <p className="hint">此决定是在有合并生效期间定下的；若拆开相关合并，此项会进入复核列表。</p>
            )}
          </div>
        );
      })}
    </section>
  );
}

/* ---------------- 寻路面板 ---------------- */

interface PathPanelProps {
  groups: Groups;
  trustedEdges: Edge[];
}

export function PathPanel({ groups, trustedEdges }: PathPanelProps) {
  const options = useMemo(
    () =>
      [...groups.members.entries()].map(([id, memberIds]) => ({
        id,
        label: groupLabel(records, memberIds),
      })),
    [groups]
  );
  const [from, setFrom] = useState('A:xm');
  const [to, setTo] = useState('B:na');
  const [paths, setPaths] = useState<Edge[][] | null>(null);

  useEffect(() => {
    if (!options.some((o) => o.id === from)) setFrom(options[0]?.id ?? '');
  }, [options, from]);
  useEffect(() => {
    if (!options.some((o) => o.id === to)) setTo(options[1]?.id ?? options[0]?.id ?? '');
  }, [options, to]);

  const labelOf = (id: string) => options.find((o) => o.id === id)?.label ?? id;

  return (
    <section className="panel">
      <h3>从一个人找另一个人</h3>
      <p className="hint">在正在采信的事实上找短路径，逐步列出中间经过的人和关系；若有两条都成立的短路径，会分别标出各自依据哪份稿。</p>
      <div className="path-form">
        <select value={from} onChange={(e) => setFrom(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="merge-eq">→</span>
        <select value={to} onChange={(e) => setTo(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
        <button className="btn" onClick={() => setPaths(findPaths(trustedEdges, from, to, 2))}>
          查找
        </button>
      </div>
      {paths !== null &&
        (paths.length === 0 ? (
          <p className="msg">正在采信的事实里，两人之间暂时没有可走的路。</p>
        ) : (
          paths.map((path, pi) => {
            const manus = [...new Set(path.map((e) => e.claim.manuscriptId))].map(manuTag).join('、');
            let cur = from;
            return (
              <div key={pi} className="path">
                <p className="path-title">
                  路径{pi === 0 ? '一' : '二'}（{path.length} 步）· 依据：{manus}
                </p>
                <ol>
                  {path.map((e, si) => {
                    const forward = e.from === cur;
                    const next = forward ? e.to : e.from;
                    const rel =
                      e.claim.type === 'partner'
                        ? '伴侣'
                        : forward
                          ? '亲子 · 长辈到晚辈'
                          : '亲子 · 晚辈到长辈';
                    const row = (
                      <li key={si}>
                        <span className="path-person">{labelOf(cur)}</span>
                        <span className={e.claim.manuscriptId === 'A' ? 'tag tag-a' : 'tag tag-b'}>
                          {manuTag(e.claim.manuscriptId)} · {rel}
                        </span>
                        <span className="path-person">{labelOf(next)}</span>
                      </li>
                    );
                    cur = next;
                    return row;
                  })}
                </ol>
              </div>
            );
          })
        ))}
    </section>
  );
}

/* ---------------- 复核面板 ---------------- */

interface ReviewPanelProps {
  items: ReviewItem[];
  onDone: (id: string) => void;
}

export function ReviewPanel({ items, onDone }: ReviewPanelProps) {
  const pending = items.filter((i) => !i.done);
  return (
    <section className="panel">
      <h3>需要复核</h3>
      <p className="hint">拆开曾认作同一人的记录后，在合并期间定下的采信决定会被重置并列入这里；其他人的改动不受影响。</p>
      {items.length === 0 ? (
        <p className="msg">暂无需要复核的项。</p>
      ) : (
        <ul className="review-list">
          {items.map((i) => (
            <li key={i.id} className={i.done ? 'review-item done' : 'review-item'}>
              <span>{i.text}</span>
              {!i.done && (
                <button className="btn btn-small" onClick={() => onDone(i.id)}>
                  标记已复核
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {pending.length > 0 && <p className="hint">还有 {pending.length} 项待复核。</p>}
    </section>
  );
}

/* ---------------- 内置案例说明 ---------------- */

export function CasesPanel() {
  return (
    <section className="panel">
      <h3>附带的两则小案例</h3>
      <div className="case">
        <p className="case-title">重名案例：两个「陈建国」</p>
        <p>
          甲稿 a5 说陈伯（陈老先生）大名陈建国；乙稿 b5 说陈伯的孙子也叫陈建国。两人同名不同人。
          若先把两份稿的「陈伯」合并，再尝试把「陈伯（陈建国）」与孙辈「陈建国」认作同一人，
          工具会指出完整的一圈（陈伯＝陈建国 → 陈伯的子女 → 陈伯＝陈建国）并保留原来的图。
        </p>
      </div>
      <div className="case">
        <p className="case-title">不完整关系案例</p>
        <p>
          乙稿 b6 没有写明陈念安与母亲的关系；b3 中周婉的母亲未具名，b5 中「孙子」的中间一代也未具名。
          未具名的人物在图上以虚线框占位，便于以后补写。
        </p>
      </div>
      <div className="case">
        <p className="case-title">建议的演示顺序</p>
        <ol>
          <li>合并「小宝」（甲）与「陈念安」（乙）——乳名与学名对上；</li>
          <li>合并两个「陈国栋」、两个「林秀英」——分歧「林秀英的伴侣」随之显现；</li>
          <li>在分歧面板切换采信对象，观察关系图与说明一起变化；</li>
          <li>寻路：从「林秀英」到「小宝＝陈念安」，可看到两条短路径各自依据的稿子；</li>
          <li>合并两个「陈伯」，再尝试合并「陈伯（陈建国）」与孙辈「陈建国」——触发循环提示；</li>
          <li>在合并期间给分歧定一个采信，然后拆开「小宝＝陈念安」——复核列表会出现对应项。</li>
        </ol>
      </div>
    </section>
  );
}
