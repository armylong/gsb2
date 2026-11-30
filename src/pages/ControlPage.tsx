import { useState } from 'react';
import { getProgram, getStepByIndex } from '../domain/programs';
import type { Program, SceneSnapshot, StepDraft } from '../domain/types';
import { useControlSession, useControllerDrafts, useShowSnapshot } from '../hooks/useShow';
import {
  displayOnline,
  expiryState,
  leaseHealth,
  leaseHealthLabel,
  publishScene,
  setDisplayDelay,
  takeoverReasonLabel,
  type PublishResult,
} from '../sync/store';
import { SceneVisual } from '../components/SceneVisual';
import { hasUnpublishedChanges } from '../domain/preview';
import { formatClock, formatSeconds, stepLabel } from '../lib/format';

interface ControlPageProps {
  showId: string;
  programId: string;
}

export function ControlPage({ showId, programId }: ControlPageProps) {
  const { config, screen, lease, presences, now } = useShowSnapshot(showId, programId);
  const session = useControlSession(showId, lease, now);
  const program = getProgram(config?.programId ?? programId);
  const draftState = useControllerDrafts(showId, program.id);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<'ok' | 'warn'>('ok');

  const step = getStepByIndex(program, draftState.stepIndex);
  const current = draftState.current;
  const dirty = hasUnpublishedChanges(screen, program, draftState.stepIndex, current);
  const activeDisplays = presences.filter((presence) => displayOnline(presence, now));
  const health = leaseHealth(lease, now);

  const publish = () => {
    const result: PublishResult = publishScene(showId, session.ownerId, buildInput(program, draftState.stepIndex, current));
    if (result.ok) {
      setNoticeTone('ok');
      setNotice(
        `已推送 ${stepLabel(result.screen.stepIndex, result.screen.stepCount)} · ${result.screen.title} · v${result.screen.revision}`,
      );
    } else {
      setNoticeTone('warn');
      setNotice(`推送失败：${rejectText(result.reason)}`);
    }
  };

  const moveTo = (index: number) => {
    draftState.setStepIndex(index);
    setNotice(null);
  };

  return (
    <main className="control-shell" data-testid="control-page">
      <header className="control-head">
        <div>
          <p className="control-head__eyebrow">控制端 · 场次 {showId}</p>
          <h1>{program.title}</h1>
          <p className="control-head__sub">{program.subtitle}</p>
        </div>
        <LeaseCard session={session} lease={lease} health={health} now={now} showId={showId} />
      </header>

      <section className="control-grid">
        <div className="control-column">
          <StepNavigator
            program={program}
            stepIndex={draftState.stepIndex}
            publishedStepId={screen?.stepId ?? null}
            onSelect={moveTo}
          />
          <RevealControls
            stepId={step.id}
            draft={current}
            defaultLegend={step.legend}
            answer={step.answer}
            onChange={(patch) => {
              draftState.updateDraft(step.id, patch);
              setNotice(null);
            }}
          />
          <PublishBar
            program={program}
            stepIndex={draftState.stepIndex}
            dirty={dirty}
            isOwner={session.isOwner}
            canTakeOver={session.canTakeOver}
            published={screen}
            onPublish={publish}
            onNext={() => moveTo(draftState.stepIndex + 1)}
            onPrev={() => moveTo(draftState.stepIndex - 1)}
          />
          {notice && (
            <p
              className={`control-notice ${noticeTone === 'warn' ? 'control-notice--warn' : ''}`}
              data-testid="control-notice"
              role="status"
            >
              {notice}
            </p>
          )}
          <PreviewCard program={program} stepIndex={draftState.stepIndex} draft={current} />
        </div>

        <div className="control-column">
          <PublishedCard screen={screen} program={program} />
          <DisplaysCard
            showId={showId}
            presences={presences}
            now={now}
            publishedRevision={screen?.revision ?? null}
          />
          <TakeoverCard session={session} lease={lease} now={now} />
          {activeDisplays.length === 0 && (
            <p className="control-hint" data-testid="no-display-hint">
              还没有展示端连接。用下方「打开展示窗口」在另一个窗口打开场次 {showId}。
            </p>
          )}
        </div>
      </section>

      <OpenLinks showId={showId} />
    </main>
  );
}

function buildInput(program: Program, stepIndex: number, draft: StepDraft) {
  const step = getStepByIndex(program, stepIndex);
  return {
    programTitle: program.title,
    programBadge: program.badge,
    stepId: step.id,
    stepIndex,
    stepCount: program.steps.length,
    kicker: step.kicker,
    title: step.title,
    body: step.body,
    illustration: step.illustration,
    accent: step.accent,
    showLegend: draft.showLegend,
    showAnswer: draft.showAnswer,
    legend: draft.legend,
    answer: step.answer,
  };
}

function rejectText(reason: string): string {
  switch (reason) {
    case 'not-owner':
      return '控制权已经转到另一个控制窗口';
    case 'released':
      return '本窗口已释放控制权';
    case 'expired':
      return '本窗口心跳超时，请重新接管';
    default:
      return '当前没有有效控制权';
  }
}

function LeaseCard({
  session,
  lease,
  health,
  now,
  showId,
}: {
  session: ReturnType<typeof useControlSession>;
  lease: ReturnType<typeof useShowSnapshot>['lease'];
  health: ReturnType<typeof leaseHealth>;
  now: number;
  showId: string;
}) {
  return (
    <section className={`lease-card lease-card--${health}`} data-testid="lease-card">
      <div className="lease-card__row">
        <span className="lease-card__tag" data-testid="lease-state">
          {lease ? lease.ownerLabel : '无人控制'}
        </span>
        <span className={`chip chip--${health}`} data-testid="lease-health">
          {leaseHealthLabel(health)}
        </span>
      </div>
      <p className="lease-card__line" data-testid="lease-epoch">
        租约第 {lease?.epoch ?? 0} 轮 · 场次 {showId}
      </p>
      <p className="lease-card__line" data-testid="control-message">
        {session.message || '连接中…'}
      </p>
      {session.holderResponsive && (
        <p className="lease-card__meta" data-testid="holder-responsive">
          原控制窗口仍在运行（后台标签页心跳会被浏览器节流），暂不接管。
        </p>
      )}
      {!session.isOwner && (
        <button
          type="button"
          className="button button--primary"
          onClick={session.takeOver}
          disabled={!session.canTakeOver}
          data-testid="takeover-button"
        >
          {session.canTakeOver
            ? '接管控制'
            : session.holderResponsive
              ? '原控制窗口仍在线'
              : '另一个控制窗口正在操作'}
        </button>
      )}
      {session.isOwner && lease && (
        <p className="lease-card__meta">
          心跳 {formatSeconds(Math.max(0, now - lease.heartbeatAt))}前 · 租约还剩{' '}
          {Math.max(0, Math.ceil((lease.expiresAt - now) / 1000))} 秒
        </p>
      )}
      {lease && (
        <p className="lease-card__meta" data-testid="lease-basis">
          接管依据：{takeoverReasonLabel(lease.takeover.reason)} · {lease.takeover.basis}
        </p>
      )}
    </section>
  );
}

function StepNavigator({
  program,
  stepIndex,
  publishedStepId,
  onSelect,
}: {
  program: Program;
  stepIndex: number;
  publishedStepId: string | null;
  onSelect: (index: number) => void;
}) {
  return (
    <section className="panel" data-testid="step-navigator">
      <header className="panel__head">
        <h2>演示步骤</h2>
        <span className="panel__hint">翻看不会外发</span>
      </header>
      <ol className="step-list">
        {program.steps.map((step, index) => {
          const isCurrent = index === stepIndex;
          const isPublished = step.id === publishedStepId;
          return (
            <li key={step.id}>
              <button
                type="button"
                className={`step-list__item ${isCurrent ? 'is-current' : ''} ${isPublished ? 'is-published' : ''}`}
                onClick={() => onSelect(index)}
                aria-current={isCurrent ? 'step' : undefined}
                data-testid={`step-item-${index}`}
              >
                <span className="step-list__index">{index + 1}</span>
                <span className="step-list__title">{step.title}</span>
                {isPublished && <span className="step-list__badge">展示中</span>}
              </button>
            </li>
          );
        })}
      </ol>
      <p className="panel__foot">
        <strong>{program.badge}</strong> · {program.description}
      </p>
    </section>
  );
}

function RevealControls({
  stepId,
  draft,
  defaultLegend,
  answer,
  onChange,
}: {
  stepId: string;
  draft: StepDraft;
  defaultLegend: string;
  answer: string;
  onChange: (patch: Partial<StepDraft>) => void;
}) {
  return (
    <section className="panel" data-testid="reveal-controls">
      <header className="panel__head">
        <h2>这一步显示什么</h2>
        <span className="panel__hint">每一步单独记住</span>
      </header>
      <label className="switch">
        <input
          type="checkbox"
          checked={draft.showLegend}
          onChange={(event) => onChange({ showLegend: event.target.checked })}
          data-testid="toggle-legend"
        />
        <span>同时显示图例</span>
      </label>
      <label className="switch">
        <input
          type="checkbox"
          checked={draft.showAnswer}
          onChange={(event) => onChange({ showAnswer: event.target.checked })}
          data-testid="toggle-answer"
        />
        <span>同时显示答案</span>
      </label>
      {draft.showLegend && (
        <label className="field">
          <span>图例文字</span>
          <textarea
            value={draft.legend}
            rows={2}
            onChange={(event) => onChange({ legend: event.target.value })}
            data-testid="legend-input"
            data-step-id={stepId}
          />
          <span className="field__hint">默认：{defaultLegend}</span>
        </label>
      )}
      {draft.showAnswer && <p className="panel__foot">答案：{answer}</p>}
    </section>
  );
}

function PublishBar({
  program,
  stepIndex,
  dirty,
  isOwner,
  canTakeOver,
  published,
  onPublish,
  onNext,
  onPrev,
}: {
  program: Program;
  stepIndex: number;
  dirty: boolean;
  isOwner: boolean;
  canTakeOver: boolean;
  published: SceneSnapshot | null;
  onPublish: () => void;
  onNext: () => void;
  onPrev: () => void;
}) {
  const step = getStepByIndex(program, stepIndex);
  const atEnd = stepIndex >= program.steps.length - 1;
  const atStart = stepIndex <= 0;
  return (
    <section className="panel panel--publish" data-testid="publish-bar">
      <div className="publish-preview-line">
        准备推送：<strong>{step.title}</strong>
        {dirty ? (
          <span className="chip chip--dirty" data-testid="dirty-badge">
            有未推送的改动
          </span>
        ) : (
          <span className="chip chip--clean" data-testid="clean-badge">
            已与展示端一致
          </span>
        )}
      </div>
      <div className="button-row">
        <button type="button" className="button" onClick={onPrev} disabled={atStart} data-testid="prev-step">
          上一步（翻看）
        </button>
        <button type="button" className="button" onClick={onNext} disabled={atEnd} data-testid="next-step">
          下一步（翻看）
        </button>
        <button
          type="button"
          className="button button--primary"
          onClick={onPublish}
          disabled={!isOwner}
          data-testid="publish-button"
          title={isOwner ? '把这幅画面推送给所有展示端' : '本窗口只读'}
        >
          推送到展示端
        </button>
      </div>
      <p className="panel__foot">
        {isOwner
          ? '翻页只改本地预览，按下推送才会改变展示端。'
          : canTakeOver
            ? '本窗口目前只读。另一个控制窗口离线后可以接管。'
            : '本窗口只读，由另一个控制窗口推送。'}
        {published && ` 当前展示版本 v${published.revision}。`}
      </p>
    </section>
  );
}

function PreviewCard({ program, stepIndex, draft }: { program: Program; stepIndex: number; draft: StepDraft }) {
  const step = getStepByIndex(program, stepIndex);
  return (
    <section className="panel panel--preview" data-testid="preview-card">
      <header className="panel__head">
        <h2>本地预览</h2>
        <span className="panel__hint">仅供讲解者查看，不外发</span>
      </header>
      <div className="preview-stage" style={{ ['--accent' as string]: step.accent }}>
        <div className="preview-stage__art">
          <SceneVisual illustration={step.illustration} accent={step.accent} />
        </div>
        <div className="preview-stage__copy">
          <span className="preview-stage__kicker">{step.kicker}</span>
          <h3>{step.title}</h3>
          <p>{step.body}</p>
          {draft.showLegend && <p className="preview-stage__legend">图例：{draft.legend}</p>}
          {draft.showAnswer && <p className="preview-stage__answer">答案：{step.answer}</p>}
        </div>
      </div>
    </section>
  );
}

function PublishedCard({ screen, program }: { screen: SceneSnapshot | null; program: Program }) {
  if (!screen) {
    return (
      <section className="panel" data-testid="published-card">
        <header className="panel__head">
          <h2>展示端当前画面</h2>
        </header>
        <p className="panel__empty">还没有发布过任何一步。</p>
      </section>
    );
  }
  const step = getStepByIndex(program, screen.stepIndex);
  return (
    <section className="panel" data-testid="published-card">
      <header className="panel__head">
        <h2>展示端当前画面</h2>
        <span className="chip chip--live" data-testid="published-revision">
          v{screen.revision}
        </span>
      </header>
      <div className="published-card__row">
        <div className="published-card__thumb">
          <SceneVisual illustration={step.illustration} accent={screen.accent} />
        </div>
        <div>
          <p className="published-card__title" data-testid="published-title">
            {stepLabel(screen.stepIndex, screen.stepCount)} · {screen.title}
          </p>
          <p className="published-card__meta">
            {screen.showLegend ? '含图例' : '无图例'} · {screen.showAnswer ? '含答案' : '无答案'}
          </p>
          <p className="published-card__meta">
            {screen.publishedBy.ownerLabel} 于 {formatClock(screen.publishedAt)} 发布
          </p>
        </div>
      </div>
    </section>
  );
}

const DELAY_OPTIONS = [0, 1000, 2500, 5000];

function DisplaysCard({
  showId,
  presences,
  now,
  publishedRevision,
}: {
  showId: string;
  presences: ReturnType<typeof useShowSnapshot>['presences'];
  now: number;
  publishedRevision: number | null;
}) {
  return (
    <section className="panel" data-testid="displays-card">
      <header className="panel__head">
        <h2>展示窗口</h2>
        <span className="panel__hint">{presences.length} 个曾连接</span>
      </header>
      {presences.length === 0 && <p className="panel__empty">还没有展示窗口连接。</p>}
      <ul className="display-list">
        {presences.map((presence) => {
          const online = displayOnline(presence, now);
          const ack = presence.ack;
          const synced = Boolean(ack && publishedRevision !== null && ack.revision === publishedRevision);
          return (
            <li
              key={presence.displayId}
              className={`display-row ${online ? 'is-online' : 'is-offline'}`}
              data-testid={`display-row-${presence.label}`}
              data-display-id={presence.displayId}
            >
              <div className="display-row__head">
                <span className="display-row__name">{presence.label}</span>
                <span
                  className={`chip ${online ? 'chip--live' : 'chip--offline'}`}
                  data-testid={`display-online-${presence.label}`}
                >
                  {online ? '在线' : '离线'}
                </span>
                {publishedRevision !== null && ack && (
                  <span
                    className={`chip ${synced ? 'chip--clean' : 'chip--dirty'}`}
                    data-testid={`display-sync-${presence.label}`}
                  >
                    {synced ? '已同步' : '落后'}
                  </span>
                )}
              </div>
              <p className="display-row__meta" data-testid={`display-ack-${presence.label}`}>
                {ack
                  ? `停在第 ${ack.stepIndex + 1} 步 · ${ack.stepTitle} · v${ack.revision}`
                  : '尚未收到画面'}
              </p>
              <p className="display-row__meta">
                {ack ? `落屏于 ${formatClock(ack.appliedAt)}` : '—'} · 实际延迟{' '}
                {presence.lagMs > 0 ? formatSeconds(presence.lagMs) : '实时'}
                {!online && ` · 最后心跳 ${formatClock(presence.heartbeatAt)}`}
              </p>
              <div className="display-row__delay" data-testid={`display-delay-${presence.label}`}>
                <span>模拟延迟</span>
                {DELAY_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`delay-chip ${presence.simulatedDelayMs === option ? 'is-active' : ''}`}
                    onClick={() => setDisplayDelay(showId, presence.displayId, option)}
                    data-testid={`delay-${presence.label}-${option}`}
                  >
                    {option === 0 ? '无' : `${option / 1000}s`}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="panel__foot">
        每个展示窗口回写“已落屏的版本号”，所以控制端能分别看到 A / B 停在哪一步。
        {presences.some((presence) => presence.simulatedDelayMs > 0) &&
          ' 设为延迟的窗口会跳过中间推送，最终停在最新发布内容。'}
      </p>
    </section>
  );
}

function TakeoverCard({
  session,
  lease,
  now,
}: {
  session: ReturnType<typeof useControlSession>;
  lease: ReturnType<typeof useShowSnapshot>['lease'];
  now: number;
}) {
  const health = leaseHealth(lease, now);
  return (
    <section className="panel" data-testid="takeover-card">
      <header className="panel__head">
        <h2>控制权核对</h2>
        <span className={`chip chip--${health}`} data-testid="takeover-health">
          {lease ? leaseHealthLabel(health) : '无人控制'}
        </span>
      </header>
      {lease ? (
        <dl className="kv">
          <div>
            <dt>当前控制</dt>
            <dd data-testid="takeover-owner">
              {lease.ownerLabel}
              {lease.ownerId === session.ownerId ? '（本窗口）' : '（另一个窗口）'}
            </dd>
          </div>
          <div>
            <dt>接管轮次</dt>
            <dd data-testid="takeover-epoch">{lease.epoch}</dd>
          </div>
          <div>
            <dt>接管依据</dt>
            <dd data-testid="takeover-basis">
              {takeoverReasonLabel(lease.takeover.reason)}：{lease.takeover.basis}
            </dd>
          </div>
          <div>
            <dt>接管时画面</dt>
            <dd data-testid="takeover-screen">
              {lease.takeover.screenRevision === null
                ? '尚无画面'
                : `第 ${(lease.takeover.screenStepIndex ?? 0) + 1} 步 · v${lease.takeover.screenRevision}`}
            </dd>
          </div>
          <div>
            <dt>接管时间</dt>
            <dd>{formatClock(lease.takeover.at)}</dd>
          </div>
          <div>
            <dt>租约状态</dt>
            <dd data-testid="takeover-expiry">
              {expiryState(lease, now)}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="panel__empty">没有人持有控制权。</p>
      )}
      {!session.isOwner && (
        <button
          type="button"
          className="button"
          onClick={session.takeOver}
          disabled={!session.canTakeOver}
          data-testid="takeover-button-panel"
        >
          在本窗口接管
        </button>
      )}
      <p className="panel__foot">
        同一场次只允许一个控制窗口推送。原窗口关闭后立即释放；原窗口卡住时，
        约 6 秒心跳过期后再确认原窗口无法回应，才可以接管。
        接管依据、接管时的画面和接管轮次都可以在这里核对。
      </p>
    </section>
  );
}

function OpenLinks({ showId }: { showId: string }) {
  const [target, setTarget] = useState(showId);
  const open = (kind: 'control' | 'show') => {
    const id = target || showId;
    const hash = `#/${kind === 'control' ? 'control' : 'show'}/${encodeURIComponent(id)}`;
    window.open(`${window.location.pathname}${hash}`, '_blank', 'noopener');
  };
  return (
    <section className="panel open-links" data-testid="open-links">
      <header className="panel__head">
        <h2>打开窗口</h2>
        <span className="panel__hint">仅本地演示</span>
      </header>
      <div className="open-links__row">
        <label className="field field--inline">
          <span>场次编号</span>
          <input
            value={target}
            onChange={(event) => setTarget(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
            data-testid="target-show-input"
          />
        </label>
        <button type="button" className="button" onClick={() => open('control')} data-testid="open-control">
          打开控制窗口
        </button>
        <button type="button" className="button button--ghost" onClick={() => open('show')} data-testid="open-display">
          打开展示窗口
        </button>
      </div>
      <p className="panel__foot">两个展示窗口会分别显示为展示屏 A / B；编号不同的场次互不干扰。</p>
    </section>
  );
}
