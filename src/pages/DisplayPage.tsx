import { useMemo } from 'react';
import type { SceneSnapshot } from '../domain/types';
import { getProgram } from '../domain/programs';
import {
  useShowSnapshot,
  useDisplaySession,
  useAppliedScreen,
  useControllerLiveness,
} from '../hooks/useShow';
import { SceneVisual } from '../components/SceneVisual';
import { formatClock, stepLabel } from '../lib/format';

interface DisplayPageProps {
  showId: string;
  programId: string;
}

export function DisplayPage({ showId, programId }: DisplayPageProps) {
  const { config, screen, lease, presences, now } = useShowSnapshot(showId, programId, 700);
  const session = useDisplaySession(showId, programId, presences, now);
  const { applied, pending } = useAppliedScreen(showId, session.displayId, screen, session.delayMs, true);

  const programIdOfShow = config?.programId ?? programId;
  const program = getProgram(programIdOfShow);
  const showing = applied;
  const stale = Boolean(showing && config && showing.sessionId !== config.sessionId);

  const controllerOnline = useControllerLiveness(showId, lease, now);
  const controllerEverPresent = Boolean(lease);

  if (!showing || stale) {
    return (
      <main className="display-shell" data-testid="display-page">
        <DisplayWait
          title={screen ? '正在准备最新画面…' : '等待控制端发布'}
          detail={
            screen
              ? '新一场演示的画面马上就到。'
              : '控制端翻到某一步并按下「推送到展示端」后，这里会同步显示。'
          }
        />
        <DisplayBadge
          label={session.label}
          online={session.online}
          controllerOnline={controllerOnline}
          everSeen={controllerEverPresent}
        />
      </main>
    );
  }

  return (
    <main className="display-shell" data-testid="display-page">
      <div className="display-stage-wrap" key={`${showing.sessionId}:${showing.stepId}`} data-testid="display-surface">
        <DisplayStage scene={showing} programId={programIdOfShow} />
        {pending && (
          <div className="display-lag" data-testid="display-lag">
            最新画面正在路上…
          </div>
        )}
      </div>
      <DisplayBadge
        label={session.label}
        online={session.online}
        controllerOnline={controllerOnline}
        everSeen={controllerEverPresent}
      />
      <p className="display-footnote" data-testid="display-footnote">
        {program.title} · {stepLabel(showing.stepIndex, showing.stepCount)} · 版本 {showing.revision} · 发布于{' '}
        {formatClock(showing.publishedAt)}
        {!controllerOnline && controllerEverPresent && ' · 控制端已离线，保留最后一次有效画面'}
      </p>
    </main>
  );
}

function DisplayStage({ scene, programId }: { scene: SceneSnapshot; programId: string }) {
  const program = useMemo(() => getProgram(programId), [programId]);
  return (
    <article
      className="display-stage"
      style={{ ['--accent' as string]: scene.accent }}
      data-testid="display-stage"
      data-revision={scene.revision}
      data-step-id={scene.stepId}
      data-step-index={scene.stepIndex}
      aria-live="polite"
    >
      <header className="display-stage__header">
        <span className="display-stage__kicker">{scene.kicker}</span>
        <span className="display-stage__counter">{stepLabel(scene.stepIndex, scene.stepCount)}</span>
      </header>
      <div className="display-stage__art">
        <SceneVisual illustration={scene.illustration} accent={scene.accent} />
      </div>
      <h1 className="display-stage__title">{scene.title}</h1>
      <p className="display-stage__body">{scene.body}</p>
      <div className="display-stage__panels">
        {scene.showLegend && (
          <section className="display-stage__panel display-stage__panel--legend" data-testid="legend-panel">
            <h2>图例</h2>
            <p data-testid="legend-text">{scene.legend}</p>
          </section>
        )}
        {scene.showAnswer && (
          <section className="display-stage__panel display-stage__panel--answer" data-testid="answer-panel">
            <h2>答案</h2>
            <p>{scene.answer}</p>
          </section>
        )}
      </div>
      <footer className="display-stage__footer">
        <span>{program.title}</span>
        <span>版本 {scene.revision}</span>
        <span>发布于 {formatClock(scene.publishedAt)}</span>
      </footer>
    </article>
  );
}

function DisplayWait({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="display-wait" data-testid="display-waiting">
      <div className="display-wait__pulse" aria-hidden="true" />
      <h1>{title}</h1>
      <p>{detail}</p>
    </div>
  );
}

function DisplayBadge({
  label,
  online,
  controllerOnline,
  everSeen,
}: {
  label: string;
  online: boolean;
  controllerOnline: boolean;
  everSeen: boolean;
}) {
  const control = controllerOnline ? '控制端在线' : everSeen ? '控制端已离线' : '等待控制端';
  return (
    <div
      className={`display-badge ${controllerOnline ? 'is-online' : 'is-offline'}`}
      data-testid="display-badge"
      data-controller-online={controllerOnline ? 'true' : 'false'}
      data-controller-ever-seen={everSeen ? 'true' : 'false'}
    >
      <span className="display-badge__dot" aria-hidden="true" />
      <span data-testid="display-badge-label">{label}</span>
      <span className="display-badge__sep">·</span>
      <span>{control}</span>
      {!online && <span className="display-badge__sep">·</span>}
      {!online && <span>本屏注册中…</span>}
    </div>
  );
}
