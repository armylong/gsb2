import { useMemo, useState } from "react";
import { useSimController, type Speed } from "./hooks/useSimController";
import { SCENARIOS, SIGNS } from "./sim/config";
import { findLayoutOverlaps, formatClock, formatDuration } from "./sim/engine";
import { SignCard } from "./components/SignCard";
import { Composer } from "./components/Composer";
import { Timeline } from "./components/Timeline";
import { InspectPanel } from "./components/InspectPanel";
import { FinalBoard } from "./components/FinalBoard";

const SPEEDS: Speed[] = [1, 2, 5, 10];

export default function App() {
  const [scenarioId, setScenarioId] = useState(SCENARIOS[0].id);
  const [inspectSignId, setInspectSignId] = useState("sign-a");
  const [inspectTime, setInspectTime] = useState<number | null>(null);
  const ctl = useSimController(scenarioId);
  const { snapshot, scenario } = ctl;

  const overlaps = useMemo(() => findLayoutOverlaps(snapshot), [snapshot]);
  const inspected = useMemo(() => {
    if (inspectTime === null) return snapshot;
    return ctl.inspectAt(inspectTime);
  }, [ctl, inspectTime, snapshot]);
  const inspectNow = inspectTime ?? snapshot.now;
  const progress = Math.min(
    1,
    Math.max(0, (snapshot.now - scenario.startAt) / scenario.durationMs),
  );

  const changeScenario = (id: string) => {
    setScenarioId(id);
    setInspectTime(null);
    const next = SCENARIOS.find((s) => s.id === id);
    if (next?.focusSignId) setInspectSignId(next.focusSignId);
  };

  return (
    <div className="app">
      <header className="hero">
        <div>
          <p className="eyebrow">电子纸门牌 · 更新演练</p>
          <h1>一块换了，另一块还留着老内容？</h1>
          <p className="lede">
            三块门牌的可用时段、刷新耗时、版面切换都在这里模拟。发稿、断电、排队、过期，
            用可暂停的模拟钟逐步复现，并随时回查某一刻画面。
          </p>
        </div>
        <div className="hero__clock">
          <div className="hero__time">{formatClock(snapshot.now)}</div>
          <div className="hero__meta">
            <span>{scenario.name}</span>
            <span>
              {formatDuration(snapshot.now - scenario.startAt)} /{" "}
              {formatDuration(scenario.durationMs)}
            </span>
          </div>
          <div className="hero__bar">
            <span style={{ width: `${progress * 100}%` }} />
          </div>
        </div>
      </header>

      <section className="panel scenario">
        <div className="scenarios">
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`scenario__btn ${s.id === scenarioId ? "scenario__btn--on" : ""}`}
              onClick={() => changeScenario(s.id)}
            >
              <strong>{s.short}</strong>
              <span>{s.name}</span>
            </button>
          ))}
        </div>
        <p className="scenario__desc">{scenario.description}</p>
        <div className="controls">
          <button type="button" className="primary" onClick={ctl.togglePlay}>
            {ctl.playing ? "暂停" : ctl.ended ? "已到终点" : "播放"}
          </button>
          <button type="button" className="ghost" onClick={ctl.reset}>
            重置
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => {
              ctl.seek(scenario.startAt + scenario.durationMs);
              setInspectTime(null);
            }}
          >
            跳到结束
          </button>
          <div className="seg">
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                className={ctl.speed === s ? "seg--on" : ""}
                onClick={() => ctl.setSpeed(s)}
              >
                {s}×
              </button>
            ))}
          </div>
          <div className="scrub">
            <input
              aria-label="模拟时钟"
              type="range"
              min={scenario.startAt}
              max={scenario.startAt + scenario.durationMs}
              step={500}
              value={snapshot.now}
              onChange={(e) => ctl.seek(Number(e.target.value))}
            />
          </div>
          <span className="hint">
            操作 {ctl.ops.length} 条 · {ctl.ended ? "已结束" : ctl.playing ? "播放中" : "已暂停"}
          </span>
        </div>
      </section>

      <section className="signs">
        {snapshot.signs.map((sign) => (
          <SignCard key={sign.config.id} sign={sign} now={snapshot.now} />
        ))}
      </section>

      <div className="columns">
        <Composer
          configs={SIGNS}
          signs={snapshot.signs}
          now={snapshot.now}
          onSend={ctl.send}
        />
        <Timeline
          scenario={scenario}
          snapshot={snapshot}
          configs={SIGNS}
          ops={ctl.ops}
          onPower={ctl.setPower}
          onSeek={(t) => {
            ctl.seek(t);
            setInspectTime(null);
          }}
        />
      </div>

      <InspectPanel
        live={snapshot}
        inspected={inspected}
        signId={inspectSignId}
        inspectTime={inspectNow}
        startAt={scenario.startAt}
        endAt={scenario.startAt + scenario.durationMs}
        onSign={setInspectSignId}
        onTime={(t) => setInspectTime(t)}
      />

      {(ctl.ended || snapshot.now >= scenario.startAt + scenario.durationMs) && (
        <FinalBoard
          snapshot={snapshot}
          overlaps={overlaps}
          onReset={() => {
            ctl.reset();
            setInspectTime(null);
          }}
          onReplay={() => {
            ctl.replay();
            setInspectTime(null);
          }}
          onSeek={(t) => {
            ctl.seek(t);
            setInspectTime(null);
          }}
        />
      )}
    </div>
  );
}
