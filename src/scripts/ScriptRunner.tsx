import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEMO_SCRIPTS, MOTIF_LABEL, type ScriptContext, type ScriptStep } from './definitions';
import {
  dispatchPair,
  stageRegistry,
  waitPairIdle,
  waitStageIdle,
} from '../state/registry';
import { ledger } from '../state/ledger';
import { useMotionSettings } from '../motion/MotionSettings';
import { Icon } from '../components/Icon';

const STEP_HOLD_DEFAULT = 1100;

export function ScriptRunner() {
  const { setOverride } = useMotionSettings();
  const [scriptId, setScriptId] = useState(DEMO_SCRIPTS[0]!.id);
  const [doneCount, setDoneCount] = useState(0);
  const [runningIndex, setRunningIndex] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);

  const doneRef = useRef(0);
  const playingRef = useRef(false);
  const runningRef = useRef(false);
  const sessionRef = useRef(0);

  const script = useMemo(
    () => DEMO_SCRIPTS.find((item) => item.id === scriptId) ?? DEMO_SCRIPTS[0]!,
    [scriptId],
  );
  const total = script.steps.length;
  const finished = doneCount >= total;

  const buildContext = useCallback((): ScriptContext => {
    const scrollTo = (anchor: string) => {
      const el = document.getElementById(anchor);
      if (!el) return;
      const reduced = document.documentElement.dataset.effectiveMotion === 'reduced';
      el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    };
    return {
      wait: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      firePair: (example, action) => dispatchPair(example, action),
      runPair: async (example, action) => {
        dispatchPair(example, action);
        await waitPairIdle(example);
      },
      settlePair: (example) => waitPairIdle(example),
      fireStage: (id, action) => stageRegistry.dispatch(id, action),
      runStage: async (id, action) => {
        stageRegistry.dispatch(id, action);
        await waitStageIdle(id);
      },
      setOverride,
      resetAll: () => {
        stageRegistry.resetAll();
        ledger.push({
          example: 'system',
          side: 'global',
          kind: 'reset',
          text: '演示脚本 / 全局重置：三个例子的六个栏位与探针全部回到初始状态',
        });
      },
      scrollTo,
      log: (text) =>
        ledger.push({ example: 'system', side: 'global', kind: 'script', text }),
    };
  }, [setOverride]);

  const executeStep = useCallback(
    async (index: number) => {
      const step: ScriptStep | undefined = script.steps[index];
      if (!step || runningRef.current) return;
      const session = sessionRef.current;
      runningRef.current = true;
      setRunningIndex(index);
      ledger.push({
        example: 'system',
        side: 'global',
        kind: 'script',
        text: `脚本「${script.name}」第 ${index + 1}/${script.steps.length} 步：${step.title}`,
      });
      try {
        await step.run?.(buildContext());
      } catch (error) {
        ledger.push({
          example: 'system',
          side: 'global',
          kind: 'system',
          text: `脚本步骤执行异常：${error instanceof Error ? error.message : String(error)}`,
        });
      } finally {
        runningRef.current = false;
        // 若执行期间切换 / 重播了脚本，旧执行不再回写新脚本的进度
        if (sessionRef.current === session) {
          setRunningIndex(null);
          doneRef.current = index + 1;
          setDoneCount(index + 1);
        }
      }
    },
    [script, buildContext],
  );

  const handleNext = useCallback(() => {
    if (runningRef.current || playingRef.current) return;
    if (doneRef.current >= script.steps.length) return;
    void executeStep(doneRef.current);
  }, [executeStep, script.steps.length]);

  const stopPlaying = useCallback(() => {
    playingRef.current = false;
    setPlaying(false);
  }, []);

  const handlePlayToggle = useCallback(async () => {
    if (playingRef.current) {
      stopPlaying();
      return;
    }
    // 已走完则从头开始
    if (doneRef.current >= script.steps.length) {
      stageRegistry.resetAll();
      doneRef.current = 0;
      setDoneCount(0);
    }
    playingRef.current = true;
    setPlaying(true);
    const ctx = buildContext();
    while (playingRef.current && doneRef.current < script.steps.length) {
      const index = doneRef.current;
      await executeStep(index);
      if (!playingRef.current) break;
      const step = script.steps[index];
      await ctx.wait(step?.holdMs ?? STEP_HOLD_DEFAULT);
    }
    playingRef.current = false;
    setPlaying(false);
  }, [buildContext, executeStep, script.steps, stopPlaying]);

  const handleReplayScript = useCallback(() => {
    playingRef.current = false;
    runningRef.current = false;
    sessionRef.current += 1;
    setPlaying(false);
    setRunningIndex(null);
    stageRegistry.resetAll();
    doneRef.current = 0;
    setDoneCount(0);
    ledger.push({
      example: 'system',
      side: 'global',
      kind: 'script',
      text: `重播脚本「${script.name}」：已重置全部例子，回到第 1 步`,
    });
  }, [script.name]);

  const selectScript = useCallback((id: string) => {
    playingRef.current = false;
    runningRef.current = false;
    sessionRef.current += 1;
    setPlaying(false);
    setRunningIndex(null);
    setScriptId(id);
    doneRef.current = 0;
    setDoneCount(0);
  }, []);

  // 卸载时停掉自动播放循环
  useEffect(() => stopPlaying, [stopPlaying]);

  const currentIndex = doneCount; // 下一个待执行步骤

  return (
    <section className="panel script-panel" id="scripts" aria-labelledby="scripts-title">
      <div className="panel__head">
        <div>
          <h2 className="panel__title" id="scripts-title">
            <Icon name="step" size={19} />
            分步演示脚本
          </h2>
          <p className="panel__desc">
            每串脚本都能「执行下一步」逐步走，也可以自动连播；脚本操作与手动点击走同一套竞态安全逻辑。
            脚本会自动滚动到对应例子，关键节拍（中途切换、重播、关闭即开、重置清场）已在步骤中标注。
          </p>
        </div>
      </div>

      <div className="script-tabs" role="tablist" aria-label="选择演示脚本">
        {DEMO_SCRIPTS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={item.id === scriptId}
            className="script-tab"
            onClick={() => selectScript(item.id)}
          >
            <span className="script-tab__name">
              <Icon name="play" size={13} />
              {item.name}
            </span>
            <span className="script-tab__tags">{item.tagline}</span>
          </button>
        ))}
      </div>

      <div className="script-body">
        <div>
          <p className="script-desc">{script.description}</p>
          <ol className="step-list">
            {script.steps.map((step, index) => {
              const state =
                index < doneCount
                  ? 'done'
                  : index === runningIndex
                    ? 'running'
                    : index === currentIndex && !finished
                      ? 'current'
                      : 'pending';
              return (
                <li key={step.id} className={`step step--${state}`}>
                  <span className="step__num" aria-hidden="true">
                    {state === 'done' ? <Icon name="check" size={14} /> : index + 1}
                  </span>
                  <div>
                    <div className="step__title">
                      {step.title}
                      {step.motifs?.map((motif) => (
                        <span key={motif} className={`motif motif--${motif}`}>
                          {MOTIF_LABEL[motif]}
                        </span>
                      ))}
                    </div>
                    <p className="step__detail">{step.detail}</p>
                  </div>
                  <span className="step__state">
                    {state === 'done'
                      ? '已执行'
                      : state === 'running'
                        ? '执行中…'
                        : state === 'current'
                          ? '下一步'
                          : '待执行'}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>

        <aside className="script-console" aria-label="脚本控制台">
          <div className="script-progress-label">
            <span>
              进度 {Math.min(doneCount, total)}/{total}
            </span>
            <span>{finished ? '已走完' : playing ? '自动连播中' : '手动逐步'}</span>
          </div>
          <div
            className="script-progress-track"
            role="progressbar"
            aria-valuenow={Math.min(doneCount, total)}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-label="脚本执行进度"
          >
            <div
              className="script-progress-bar"
              style={{ width: `${total === 0 ? 0 : (doneCount / total) * 100}%` }}
            />
          </div>

          <p className="script-current-hint">
            {finished
              ? '本串脚本已走完。可以「从头重播」，或切换到另一串脚本对照。'
              : runningIndex !== null
                ? '正在执行当前步骤，注意观察两栏与状态记录…'
                : `下一步：${script.steps[currentIndex]?.title ?? ''}`}
          </p>

          <button
            type="button"
            className="btn btn--primary"
            onClick={handleNext}
            disabled={runningIndex !== null || playing || finished}
          >
            <Icon name="step" size={15} />
            {finished ? '已完成' : `执行第 ${doneCount + 1} 步`}
          </button>

          <div className="script-console__row">
            <button
              type="button"
              className={`btn ${playing ? 'btn--teal' : ''}`}
              onClick={handlePlayToggle}
            >
              <Icon name={playing ? 'pause' : 'play'} size={14} />
              {playing ? '暂停连播' : '自动连播'}
            </button>
            <button type="button" className="btn btn--ghost" onClick={handleReplayScript}>
              <Icon name="replay" size={14} />
              从头重播
            </button>
          </div>

          <p style={{ fontSize: 11.5, color: 'var(--text-3)', margin: 0 }}>
            提示：自动连播会在每步后停留观察；「中途切换」一步内部自带 360ms 节拍。
          </p>
        </aside>
      </div>
    </section>
  );
}
