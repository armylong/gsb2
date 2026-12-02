import { EPaperScreen } from "./SignCard";
import { formatClock, formatDuration } from "../sim/engine";
import { LAYOUT_LABEL } from "../sim/types";
import { windowLabel } from "../sim/config";
import type { SimSnapshot } from "../sim/types";

interface Props {
  snapshot: SimSnapshot;
  overlaps: { aSignId: string; bSignId: string; start: number; end: number }[];
  onReset: () => void;
  onReplay: () => void;
  onSeek: (t: number) => void;
}

export function FinalBoard({ snapshot, overlaps, onReset, onReplay, onSeek }: Props) {
  return (
    <section className="panel final">
      <div className="panel__head">
        <h2>演练结束 · 各牌最终画面</h2>
        <div className="final__actions">
          <button type="button" className="ghost" onClick={onReplay}>
            重新播放
          </button>
          <button type="button" className="ghost danger" onClick={onReset}>
            从剧本重置
          </button>
        </div>
      </div>

      <div className="final__grid">
        {snapshot.signs.map((sign) => {
          const pending = sign.queue.length;
          const active = sign.active;
          return (
            <div key={sign.config.id} className="final__card">
              <header>
                <h3>{sign.config.name}</h3>
                <span className={`chip ${pending + (active ? 1 : 0) === 0 ? "chip--ok" : "chip--warn"}`}>
                  {active
                    ? "仍在刷新"
                    : pending > 0
                      ? `还剩 ${pending} 份待办`
                      : "全部处理完"}
                </span>
              </header>
              <EPaperScreen page={sign.displayed} />
              <dl className="final__facts">
                <div>
                  <dt>版面</dt>
                  <dd>{LAYOUT_LABEL[sign.displayed.layout]}</dd>
                </div>
                <div>
                  <dt>时段</dt>
                  <dd>{windowLabel(sign.config.windows)}</dd>
                </div>
                <div>
                  <dt>换完次数</dt>
                  <dd>{sign.displayRecords.filter((r) => r.kind === "refresh").length}</dd>
                </div>
                <div>
                  <dt>最后换完</dt>
                  <dd>{sign.lastCompletedAt ? formatClock(sign.lastCompletedAt) : "未刷新"}</dd>
                </div>
              </dl>
              {pending > 0 && (
                <p className="final__left">待办：{sign.queue.map((j) => `#${j.dispatchSeq}`).join("、")}</p>
              )}
            </div>
          );
        })}
      </div>

      <div className="final__overlaps">
        <h3>版面切换重叠</h3>
        {overlaps.length === 0 ? (
          <p className="muted">本剧本没有版面切换重叠。</p>
        ) : (
          <ul>
            {overlaps.map((o, i) => (
              <li key={i}>
                <button type="button" className="link" onClick={() => onSeek(o.start)}>
                  {formatClock(o.start)}
                </button>
                {" — "}
                {formatClock(o.end)}（约 {formatDuration(o.end - o.start)}），
                {" "}
                {snapshot.signs.find((s) => s.config.id === o.aSignId)?.config.name} ×{" "}
                {snapshot.signs.find((s) => s.config.id === o.bSignId)?.config.name}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
