import type { Attempt, CharacterDef, EvalResult, ReplayRequest } from '../types';
import { formatTime } from '../lib/storage';
import { ConfirmButton } from './ui';

const OUTCOME_BADGE: Record<string, { label: string; cls: string }> = {
  correct: { label: '正确', cls: 'ok' },
  swap: { label: '互换通过', cls: 'swap' },
  early: { label: '顺序不符', cls: 'bad' },
  'closing-early': { label: '收尾过早', cls: 'bad' },
  duplicate: { label: '重复', cls: 'muted' },
  pending: { label: '待判断', cls: 'wait' },
};

function OutcomeBadge({ outcome }: { outcome: string }) {
  const b = OUTCOME_BADGE[outcome] ?? { label: outcome, cls: 'muted' };
  return <span className={`badge ${b.cls}`}>{b.label}</span>;
}

interface HistoryPanelProps {
  char: CharacterDef;
  attempts: Attempt[];
  evalActive: EvalResult;
  evalA: EvalResult;
  evalB: EvalResult;
  profileId: 'A' | 'B';
  onUndo: () => void;
  onClear: () => void;
  onReplay: (req: Omit<ReplayRequest, 'nonce'>) => void;
}

export function HistoryPanel({
  char,
  attempts,
  evalActive,
  evalA,
  evalB,
  profileId,
  onUndo,
  onClear,
  onReplay,
}: HistoryPanelProps) {
  return (
    <section className="panel history-panel">
      <div className="panel-title-row">
        <h2 className="panel-title">核对明细 · {char.char}</h2>
        <span className="count-pill">{attempts.length} 笔</span>
      </div>

      <div className="history-actions">
        <button className="btn warn-ghost" onClick={onUndo} disabled={attempts.length === 0}>
          ↩ 撤销上一笔
        </button>
        <ConfirmButton className="btn danger-ghost" onConfirm={onClear} disabled={attempts.length === 0} confirmText="确认清空整段？">
          🗑 清空重练
        </ConfirmButton>
      </div>

      {attempts.length === 0 ? (
        <div className="history-empty">
          <div className="empty-ink">字</div>
          <p>还没有比划记录。</p>
          <p className="muted">在左侧写字格沿笔道写一遍，或载入下方课堂示例，立即看到两套解释的核对差异。</p>
        </div>
      ) : (
        <ol className="hist-list">
          {attempts.map((a, i) => {
            const v = evalActive.verdicts[i];
            const vA = evalA.verdicts[i];
            const vB = evalB.verdicts[i];
            if (!v) return null;
            const severe = v.order.outcome === 'closing-early' || v.order.outcome === 'early';
            const recognized = v.geo.strokeId ? char.strokes.find((s) => s.id === v.geo.strokeId) : null;
            return (
              <li key={a.id} className={`hist-row ${severe ? 'severe' : v.order.outcome === 'swap' ? 'swap-row' : ''}`}>
                <div className="hist-head">
                  <span className="hist-index">{i + 1}</span>
                  <span className="hist-time">{formatTime(a.createdAt)}</span>
                  {a.source === 'sample' && <span className="tag sample-tag">示例·{a.sampleLabel}</span>}
                  <span className="hist-spacer" />
                  <button
                    className="replay-btn"
                    title="回放这一笔：落笔、方向、抬笔"
                    onClick={() => onReplay({ points: a.points, title: `${char.char} 第${i + 1} 笔回放`, tone: 'cinnabar' })}
                  >
                    ▶ 回放
                  </button>
                </div>

                <div className="hist-badges">
                  {v.geo.wasPending && v.geo.resolvedBy !== undefined && (
                    <span className="badge wait">模糊笔道→第{v.geo.resolvedBy + 1}笔区分</span>
                  )}
                  {v.geo.status === 'ambiguous' && !v.geo.strokeId && <span className="badge wait">待判断</span>}
                  {v.geo.reversed && <span className="badge bad">同笔反向</span>}
                  {v.geo.jumpLike && v.geo.landedOther && <span className="badge bad">跳笔·串邻笔</span>}
                  {recognized && v.geo.status === 'matched' && (
                    <span className="badge info">
                      识别：第{recognized.index}笔 {recognized.name}
                      {v.geo.reversed ? '·方向反' : v.geo.orientation === 'reverse' ? '·反向' : '·顺向'}
                    </span>
                  )}
                  {!v.geo.strokeId && v.geo.status !== 'ambiguous' && <span className="badge bad">未贴合</span>}
                  <OutcomeBadge outcome={v.order.outcome} />
                </div>

                <p className="hist-summary">{v.summary}</p>

                <div className="dual-rules">
                  <span className={`dual ${vA?.order.outcome === 'swap' || vA?.order.outcome === 'correct' ? 'pass' : vA?.order.outcome === 'pending' ? 'wait' : 'fail'}`}>
                    甲：<OutcomeBadge outcome={vA?.order.outcome ?? 'pending'} />
                  </span>
                  <span className={`dual ${vB?.order.outcome === 'swap' || vB?.order.outcome === 'correct' ? 'pass' : vB?.order.outcome === 'pending' ? 'wait' : 'fail'}`}>
                    乙：<OutcomeBadge outcome={vB?.order.outcome ?? 'pending'} />
                  </span>
                  {profileId && <span className="active-rule-note">（当前显示：{profileId === 'A' ? '甲' : '乙'}的详细判定）</span>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

interface SampleBarProps {
  char: CharacterDef;
  onLoadSample: (sampleId: string) => void;
}

/** 当前字的课堂示例脚本入口 */
export function SampleBar({ char, onLoadSample }: SampleBarProps) {
  if (char.samples.length === 0) {
    return (
      <div className="sample-bar empty">
        <span className="sample-bar-label">课堂示例</span>
        <span className="muted">「{char.char}」暂无脚本示例，可直接在格中手动比划；导出的示例包固定包含「王·收尾过早」与「从·笔序可交换」。</span>
      </div>
    );
  }
  return (
    <div className="sample-bar">
      <span className="sample-bar-label">一键载入课堂示例</span>
      <div className="sample-buttons">
        {char.samples.map((s) => (
          <ConfirmButton
            key={s.id}
            className={`sample-btn tag-${s.tag.includes('交换') || s.tag.includes('互换') ? 'swap' : s.tag.includes('过早') ? 'bad' : 'wait'}`}
            onConfirm={() => onLoadSample(s.id)}
            confirmText="替换当前比划？再点确认"
            title={s.description}
          >
            <span className="sample-tag-pill">{s.tag}</span>
            <span className="sample-title">{s.title}</span>
          </ConfirmButton>
        ))}
      </div>
    </div>
  );
}
