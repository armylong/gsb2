import { useEffect, useMemo, useRef, useState } from 'react';
import { useMotion } from '../motion/MotionContext';
import { lab } from '../lib/bridge';
import { SCRIPTS, logScriptStep, sleep, type ScriptApi } from '../scripts/definitions';
import { CheckIcon, PauseIcon, PlayIcon, ReplayIcon } from './Icons';

/**
 * 分步脚本控制台：单步执行 / 自动连播 / 暂停 / 从头重播 / 切换脚本。
 * 所有动作都经 LabBridge 驱动真实栏位；切换脚本或重播会先把整个实验室
 * 恢复初始状态并把动效覆盖归位「跟随系统」，保证每串剧本起点一致。
 */
export function ScriptConsole() {
  const { setOverride } = useMotion();
  const [scriptId, setScriptId] = useState(SCRIPTS[0].id);
  const [cursor, setCursor] = useState(0);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [autoplaying, setAutoplaying] = useState(false);

  const scenarioRef = useRef(0);
  const stopTokenRef = useRef(0);

  const script = SCRIPTS.find((s) => s.id === scriptId) ?? SCRIPTS[0];
  const total = script.steps.length;
  const api = useMemo<ScriptApi>(() => ({ sleep, setOverride }), [setOverride]);

  // 顶部「全部恢复初始」或任何 lab.resetAll() 都会广播该事件：脚本进度同步归零，
  // 并作废旧场景中还在 await 的步骤回调。
  useEffect(() => {
    const onExternalReset = () => {
      stopTokenRef.current += 1;
      scenarioRef.current += 1;
      setAutoplaying(false);
      setActiveIndex(null);
      setCursor(0);
    };
    window.addEventListener('motion-lab:reset-all', onExternalReset);
    return () => window.removeEventListener('motion-lab:reset-all', onExternalReset);
  }, []);

  const execute = async (index: number, scenario: number) => {
    setActiveIndex(index);
    logScriptStep(script, index);
    try {
      await script.steps[index].run(api);
    } catch (error) {
      console.error(`[script ${script.id} step ${index}] 执行失败`, error);
    } finally {
      // 只有当前剧本场景仍有效时才推进进度（切换 / 重播会作废旧场景）。
      if (scenario === scenarioRef.current) {
        setCursor(index + 1);
        setActiveIndex(null);
      }
    }
  };

  const handleNext = async () => {
    if (activeIndex !== null || autoplaying || cursor >= total) return;
    await execute(cursor, scenarioRef.current);
  };

  const handleAutoplay = async () => {
    if (autoplaying) {
      // 请求暂停：当前这一步走完后不再继续。
      stopTokenRef.current += 1;
      setAutoplaying(false);
      return;
    }
    if (activeIndex !== null) return;
    let start = cursor;
    if (cursor >= total) {
      setCursor(0);
      start = 0;
    }
    const token = (stopTokenRef.current += 1);
    const scenario = scenarioRef.current;
    setAutoplaying(true);
    for (let i = start; i < total; i += 1) {
      if (token !== stopTokenRef.current || scenario !== scenarioRef.current) break;
      await execute(i, scenario);
      if (token !== stopTokenRef.current || scenario !== scenarioRef.current) break;
      await sleep(320);
    }
    if (token === stopTokenRef.current && scenario === scenarioRef.current) {
      setAutoplaying(false);
    }
  };

  const resetScenario = (nextScriptId?: string) => {
    stopTokenRef.current += 1;
    scenarioRef.current += 1;
    setAutoplaying(false);
    setActiveIndex(null);
    setCursor(0);
    if (nextScriptId) setScriptId(nextScriptId);
    lab.resetAll();
    setOverride('system');
  };

  return (
    <section className="script-console chrome-anim" id="scripts" aria-labelledby="scripts-title">
      <header className="script-console__head">
        <div>
          <h2 id="scripts-title" className="section-title">
            分步演示脚本
          </h2>
          <p className="section-desc">
            每串剧本都能「执行下一步」逐步对照，也可以自动连播；步骤中的等待是为了让过渡与阅读时长真实发生。
          </p>
        </div>
      </header>

      <div className="script-tabs" role="tablist" aria-label="选择演示脚本">
        {SCRIPTS.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={scriptId === s.id}
            className={`script-tab ${scriptId === s.id ? 'is-active' : ''}`}
            data-script={s.id}
            onClick={() => resetScenario(s.id)}
          >
            <span className="script-tab__name">{s.name}</span>
            <span className="script-tab__tag">{s.tagline}</span>
          </button>
        ))}
      </div>

      <div className="script-body">
        <ol className="script-steps" aria-label={`${script.name}的步骤`}>
          {script.steps.map((step, i) => {
            const done = i < cursor;
            const active = i === activeIndex;
            return (
              <li
                key={step.id}
                className={`step ${done ? 'step--done' : ''} ${active ? 'step--active' : ''}`}
                data-step-index={i + 1}
              >
                <span className="step__marker" aria-hidden="true">
                  {done ? <CheckIcon size={13} /> : active ? <span className="spinner" /> : i + 1}
                </span>
                <div className="step__body">
                  <p className="step__title">
                    {i + 1}. {step.title}
                    {active && <span className="step__running">执行中…</span>}
                  </p>
                  <p className="step__cue">{step.cue}</p>
                </div>
              </li>
            );
          })}
        </ol>

        <div className="script-controls">
          <div className="script-progress" aria-live="polite">
            <span className="script-progress__label" data-script-progress>
              步骤 {cursor}/{total}
            </span>
            <span className="script-progress__bar" aria-hidden="true">
              <i style={{ width: `${(cursor / total) * 100}%` }} />
            </span>
          </div>
          <div className="script-buttons">
            <button
              type="button"
              className="btn btn--primary"
              data-script-next
              onClick={handleNext}
              disabled={activeIndex !== null || autoplaying || cursor >= total}
            >
              <PlayIcon size={14} />
              {cursor >= total ? '本串已走完' : `执行第 ${cursor + 1} 步`}
            </button>
            <button
              type="button"
              className={`btn ${autoplaying ? 'btn--warning' : ''}`}
              data-script-autoplay
              onClick={handleAutoplay}
              disabled={activeIndex !== null && !autoplaying}
            >
              {autoplaying ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
              {autoplaying ? '暂停连播' : '自动连播'}
            </button>
            <button type="button" className="btn btn--ghost" data-script-replay onClick={() => resetScenario()}>
              <ReplayIcon size={14} />
              从头重播
            </button>
          </div>
          <p className="script-controls__hint">
            「从头重播」会先把六个栏位与探针恢复初始、覆盖归位跟随系统，再把进度归零；
            之后可逐步执行，也可直接连播。
          </p>
        </div>
      </div>
    </section>
  );
}
