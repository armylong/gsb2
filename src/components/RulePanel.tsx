import type { CharacterDef, EvalResult, ProfileId, RuleProfile, StrokeDef } from '../types';
import { STROKE_KIND_LABEL } from '../types';

const DIR_HINT: Record<StrokeDef['kind'], string> = {
  heng: '左 → 右',
  shu: '上 → 下',
  hengzhe: '先横（左→右）再折向下',
  pie: '右上 → 左下',
  na: '左上 → 右下',
  dian: '轻落笔，向右下按',
  shuwangou: '先竖下行，再右弯钩出',
};

const OUTCOME_SHORT: Record<string, { label: string; cls: string }> = {
  correct: { label: '正确', cls: 'ok' },
  swap: { label: '可互换', cls: 'swap' },
  early: { label: '过早', cls: 'bad' },
  'closing-early': { label: '收尾过早', cls: 'bad' },
  duplicate: { label: '重复', cls: 'muted' },
  pending: { label: '待判断', cls: 'wait' },
};

interface RulePanelProps {
  char: CharacterDef;
  profileId: ProfileId;
  evalResult: EvalResult;
  evalA: EvalResult;
  evalB: EvalResult;
  onProfileChange: (id: ProfileId) => void;
  onInspectStroke: (id: string) => void;
}

export function RulePanel({ char, profileId, evalResult, evalA, evalB, onProfileChange, onInspectStroke }: RulePanelProps) {
  const activeProfile: RuleProfile = char.profiles.find((p) => p.id === profileId)!;
  const pendingVerdict = evalResult.pendingIndex != null ? evalResult.verdicts[evalResult.pendingIndex] : null;
  const pendingCandidateIds = new Set(pendingVerdict?.geo.candidateIds ?? []);

  // 每笔的归属判定（取首个让该笔落定的判定）
  const assignmentOutcome = new Map<string, string>();
  for (const v of evalResult.verdicts) {
    const id = v.geo.strokeId;
    if (id && v.order.outcome !== 'duplicate' && !assignmentOutcome.has(id)) {
      assignmentOutcome.set(id, v.order.outcome);
    }
  }
  const doneSet = new Set(evalResult.done);
  const allowedSet = new Set(evalResult.allowedNext);

  return (
    <section className="panel rule-panel">
      <h2 className="panel-title">两套笔顺解释</h2>
      <div className="profile-cards">
        {char.profiles.map((p) => {
          const active = p.id === profileId;
          const ev = p.id === 'A' ? evalA : evalB;
          const badCount = ev.verdicts.filter((v) => ['early', 'closing-early'].includes(v.order.outcome)).length;
          const swapCount = ev.verdicts.filter((v) => v.order.outcome === 'swap').length;
          return (
            <button
              key={p.id}
              className={`profile-card ${p.id === 'A' ? 'tone-a' : 'tone-b'} ${active ? 'active' : ''}`}
              onClick={() => onProfileChange(p.id)}
              aria-pressed={active}
            >
              <div className="profile-card-head">
                <span className={`profile-dot ${p.id === 'A' ? 'dot-a' : 'dot-b'}`}>{p.id}</span>
                <span className="profile-name">{p.shortName}</span>
                {active && <span className="profile-check">✓ 当前核对</span>}
              </div>
              <p className="profile-desc">{p.description}</p>
              <p className="profile-order">{p.orderText}</p>
              {char.samples.length > 0 && ev.verdicts.length > 0 && (
                <div className="profile-stats">
                  {badCount > 0 && <span className="stat bad">{badCount} 笔不符</span>}
                  {swapCount > 0 && <span className="stat swap">{swapCount} 笔按互换通过</span>}
                  {badCount === 0 && swapCount === 0 && ev.verdicts.length > 0 && <span className="stat ok">整段通过</span>}
                </div>
              )}
            </button>
          );
        })}
      </div>
      <p className="switch-hint">切换解释后，已比划的整段轨迹会按新规则立即重新核对，历史判定同步更新。</p>

      <h2 className="panel-title mt">接下来哪些还能写</h2>
      {evalResult.pendingIndex != null && (
        <div className="pending-banner">
          ⏳ 有一笔笔道介于相邻笔之间，暂不认定；请再写一笔，系统会结合本套规则把它区分开。
        </div>
      )}
      {evalResult.allowedNext.length > 0 ? (
        <div className="next-chips">
          {evalResult.allowedNext.map((id) => {
            const s = char.strokes.find((x) => x.id === id)!;
            const isFocus = evalResult.focusStrokeId === id;
            return (
              <button key={id} className={`next-chip ${isFocus ? 'focus' : ''}`} onClick={() => onInspectStroke(id)}>
                <span className="chip-num">{s.index}</span>
                <span className="chip-text">
                  <b>{s.name}</b>
                  <small>{DIR_HINT[s.kind]}</small>
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="all-done">✓ 本字 {char.strokes.length} 笔已全部落定，可撤销一笔继续调整，或切换另一套解释复核。</div>
      )}
      <p className="rule-current-note">
        当前生效：<b>{activeProfile.name}</b>。{activeProfile.description}
      </p>

      <h2 className="panel-title mt">逐笔清单（点击可在格中单独查看）</h2>
      <ul className="stroke-checklist">
        {char.strokes.map((s) => {
          const done = doneSet.has(s.id);
          const allowed = allowedSet.has(s.id);
          const outcome = assignmentOutcome.get(s.id);
          const isPendingCandidate = pendingCandidateIds.has(s.id);
          const stateCls = done ? 'done' : isPendingCandidate ? 'pending' : allowed ? 'allowed' : 'locked';
          const badge = done && outcome ? OUTCOME_SHORT[outcome] : null;
          return (
            <li key={s.id}>
              <button className={`stroke-row ${stateCls}`} onClick={() => onInspectStroke(s.id)}>
                <span className="row-num">{s.index}</span>
                <span className="row-main">
                  <span className="row-name">
                    {s.name}
                    <em>{STROKE_KIND_LABEL[s.kind]}</em>
                  </span>
                  <span className="row-meta">
                    起({s.nodes[0].x},{s.nodes[0].y}) → 收({s.nodes[s.nodes.length - 1].x},{s.nodes[s.nodes.length - 1].y})
                    {s.nodes.length > 2 ? ` · 转折${s.nodes.length - 2}` : ' · 直笔'} · {DIR_HINT[s.kind]}
                  </span>
                </span>
                <span className={`row-status ${stateCls}`}>
                  {done ? (badge ? <span className={`badge ${badge.cls}`}>{badge.label}</span> : '已写') : isPendingCandidate ? '待判断' : allowed ? '可写' : '未解锁'}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
