import { formatClock, formatDuration } from "../sim/engine";
import type { PageContent, SignSnapshot } from "../sim/types";

interface Props {
  sign: SignSnapshot;
  now: number;
}

/** 电子纸画面：按版面样式画一页。 */
export function EPaperScreen({
  page,
  tone = "normal",
}: {
  page: PageContent;
  tone?: "normal" | "stale" | "offline";
}) {
  return (
    <div className={`epaper epaper--${page.layout} epaper--${tone}`}>
      <div className="epaper__rule" />
      <div className="epaper__title">{page.title}</div>
      <div className="epaper__subtitle">{page.subtitle}</div>
      {page.footer && <div className="epaper__footer">{page.footer}</div>}
      {tone === "stale" && <div className="epaper__stale">· 保留旧页 ·</div>}
    </div>
  );
}

export function SignCard({ sign, now }: Props) {
  const active = sign.active;
  const queued = sign.queue;
  const phase = !sign.power
    ? queued.length > 0 || active
      ? "等恢复供电"
      : "已断电"
    : active
      ? "正在刷新"
      : queued.length > 0
        ? "已排队"
        : sign.lastCompletedAt !== null
          ? "已换完"
          : "待机";

  const sentJobs = sign.jobs.filter((j) => j.enqueuedAt <= now);
  const latest = sentJobs.at(-1);
  const latestText = latest
    ? `#${latest.dispatchSeq}『${latest.content.title}』`
    : "还没给这块牌发过稿";

  const progress = active
    ? Math.min(
        1,
        (now - active.startedAt) / Math.max(1, active.phases.completesAt - active.startedAt),
      )
    : 0;

  return (
    <article className={`sign sign--${phaseClass(sign)}`} aria-label={sign.config.name}>
      <header className="sign__head">
        <div>
          <h3>{sign.config.name}</h3>
          <p className="sign__loc">{sign.config.location}</p>
        </div>
        <span className="sign__phase">{phase}</span>
      </header>

      <EPaperScreen
        page={sign.displayed}
        tone={!sign.power ? "offline" : active ? "stale" : "normal"}
      />

      {active && (
        <div className="sign__progress">
          <div className="sign__bar">
            <span style={{ width: `${progress * 100}%` }} />
          </div>
          <p>
            正刷第 {active.dispatchSeq} 版 · 剩{" "}
            {formatDuration(Math.max(0, active.phases.completesAt - now))}
            {active.phases.layoutChanged && <span className="tag">换版面</span>}
          </p>
        </div>
      )}

      <dl className="sign__facts">
        <div>
          <dt>刷新耗时</dt>
          <dd>
            {formatDuration(sign.config.refreshMs)}
            {sign.config.layoutSwitchMs > 0 && ` + 版面 ${formatDuration(sign.config.layoutSwitchMs)}`}
          </dd>
        </div>
        <div>
          <dt>当前页</dt>
          <dd>{sign.displayed.title}</dd>
        </div>
        <div>
          <dt>最近换完</dt>
          <dd>{sign.lastCompletedAt ? formatClock(sign.lastCompletedAt) : "—"}</dd>
        </div>
      </dl>

      <div className="sign__latest">
        <span className="sign__latest-label">最近送出</span>
        <span className="sign__latest-main">{latestText}</span>
      </div>

      <div className="sign__queue">
        <h4>
          待处理 <span className="badge">{queued.length}</span>
        </h4>
        {queued.length === 0 ? (
          <p className="muted">
            {active ? "没有后续稿件" : sign.power ? "队列为空" : "断电中，待办停摆"}
          </p>
        ) : (
          <ol>
            {queued.map((job, i) => (
              <li key={job.id}>
                <span className="sign__order">{i === 0 ? "下一份" : `+${i + 1}`}</span>
                <span className="sign__jobtitle">#{job.dispatchSeq}『{job.content.title}』</span>
                <span className="sign__ttl">
                  有效至 {formatClock(job.expiresAt)}
                  {job.attempts > 0 && ` · 断过 ${job.attempts} 次`}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </article>
  );
}

function phaseClass(sign: SignSnapshot): string {
  if (!sign.power) return "off";
  if (sign.active) return "busy";
  if (sign.queue.length > 0) return "waiting";
  if (sign.lastCompletedAt !== null) return "done";
  return "idle";
}
