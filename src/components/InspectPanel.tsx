import { useMemo } from "react";
import { EPaperScreen } from "./SignCard";
import { explainJobsAt, formatClock } from "../sim/engine";
import type { SimSnapshot, SignSnapshot } from "../sim/types";

interface Props {
  live: SimSnapshot;
  inspected: SimSnapshot;
  signId: string;
  inspectTime: number;
  startAt: number;
  endAt: number;
  onSign: (id: string) => void;
  onTime: (t: number) => void;
}

export function InspectPanel({
  live,
  inspected,
  signId,
  inspectTime,
  startAt,
  endAt,
  onSign,
  onTime,
}: Props) {
  const sign = inspected.signs.find((s) => s.config.id === signId) ?? inspected.signs[0];
  const records = useMemo(() => displayRecordsAt(sign), [sign]);
  const notShown = useMemo(
    () => explainJobsAt(inspected, sign.config.id),
    [inspected, sign.config.id],
  );

  const pct = ((inspectTime - startAt) / (endAt - startAt)) * 100;
  const isNow = Math.abs(inspectTime - live.now) < 1;

  return (
    <section className="panel inspect">
      <div className="panel__head">
        <h2>查这一刻的画面</h2>
        <span className="hint">
          {isNow ? "正在看模拟当前时刻" : `回查 ${formatClock(inspectTime)}（只读，不影响演练）`}
        </span>
      </div>

      <div className="inspect__controls">
        <div className="seg">
          {inspected.signs.map((s) => (
            <button
              key={s.config.id}
              type="button"
              className={s.config.id === sign.config.id ? "seg--on" : ""}
              onClick={() => onSign(s.config.id)}
            >
              {s.config.name.replace("牌", "")}
            </button>
          ))}
        </div>
        <div className="inspect__time">
          <input
            aria-label="回查时刻"
            type="range"
            min={startAt}
            max={endAt}
            step={1000}
            value={inspectTime}
            onChange={(e) => onTime(Number(e.target.value))}
          />
          <div className="inspect__marks">
            <span>{formatClock(startAt)}</span>
            <b>{formatClock(inspectTime)}</b>
            <span>{formatClock(endAt)}</span>
          </div>
          <div className="track">
            <span className="track__fill" style={{ width: `${pct}%` }} />
            <span className="track__now" style={{ left: `${pct}%` }} />
          </div>
        </div>
      </div>

      <div className="inspect__body">
        <div className="inspect__screen">
          <EPaperScreen page={sign.displayed} />
          <div className="inspect__meta">
            <span>
              最终来源：{sign.displayRecords.at(-1)?.dispatchSeq != null
                ? `第 ${sign.displayRecords.at(-1)!.dispatchSeq} 版`
                : "初始画面"}
            </span>
            <span>{formatClock(sign.displayRecords.at(-1)?.at ?? startAt)}</span>
          </div>
        </div>

        <div className="inspect__records">
          <h3>更新记录（本牌）</h3>
          {records.length === 0 ? (
            <p className="muted">这一刻之前还没有任何更新。</p>
          ) : (
            <ul>
              {records.map((r) => (
                <li key={`${r.at}-${r.dispatchSeq ?? "init"}`} className="rec">
                  <span className="rec__time">{formatClock(r.at)}</span>
                  <span className="rec__main">
                    {r.dispatchSeq != null ? (
                      <>
                        第 <b>{r.dispatchSeq}</b> 版『{r.page.title}』
                      </>
                    ) : (
                      <>初始画面『{r.page.title}』</>
                    )}
                  </span>
                  <span className="rec__tag">{r.kind === "initial" ? "上电" : "换完"}</span>
                </li>
              ))}
            </ul>
          )}

          <h3>尚未显示的原因</h3>
          {notShown.length === 0 ? (
            <p className="muted">没有待显示的稿件。</p>
          ) : (
            <ul>
              {notShown.map((n) => (
                <li key={n.dispatchId} className="reason">
                  <span className={`dot dot--${n.status}`} />
                  <span className="reason__main">
                    <b>第 {n.dispatchSeq} 版</b> · {n.reason}
                    <small>{n.detail}</small>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="inspect__live">
        <span>实时演练现在 {formatClock(live.now)}</span>
        <button type="button" className="ghost" onClick={() => onTime(live.now)}>
          跳到当前
        </button>
      </div>
    </section>
  );
}

function displayRecordsAt(sign: SignSnapshot) {
  return sign.displayRecords;
}
