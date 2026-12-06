import { useEffect, useRef, useState } from 'react';
import { DEMO_SCRIPT, type DemoStep } from '../demo/script';

interface Props {
  onPlayStep: (index: number) => void;
  onReplay: () => void;
  onReset: () => void;
}

/**
 * 内置演示播放器：逐步推进 / 自动播放 / 重放。
 * 每一步的“预期结果”直接写在卡片上，方便只看记录核对。
 */
export function DemoPlayer({ onPlayStep, onReplay, onReset }: Props) {
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const timerRef = useRef<number | null>(null);

  const total = DEMO_SCRIPT.length;
  const finished = cursor >= total;

  useEffect(() => {
    if (!playing) return;
    if (cursor >= total) {
      setPlaying(false);
      return;
    }
    timerRef.current = window.setTimeout(() => {
      onPlayStep(cursor);
      setCursor((c) => c + 1);
    }, 1400);
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [playing, cursor, total, onPlayStep]);

  const stepOnce = () => {
    if (finished) return;
    setPlaying(false);
    onPlayStep(cursor);
    setCursor((c) => c + 1);
  };

  const replay = () => {
    setPlaying(false);
    onReplay();
    setCursor(0);
  };

  const reset = () => {
    setPlaying(false);
    onReset();
    setCursor(0);
  };

  return (
    <section className="card" aria-label="交错操作演示">
      <h2>内置演示：保存 A 与读取 B 交错到达</h2>
      <div className="btn-row">
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => setPlaying((p) => !p)}
          disabled={finished}
          aria-pressed={playing}
        >
          {playing ? '暂停自动播放' : finished ? '演示已播完' : '自动播放全部'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={stepOnce}
          disabled={finished}
        >
          逐步推进（第 {Math.min(cursor + 1, total)} / {total} 步）
        </button>
        <button type="button" className="btn" onClick={replay}>
          从头重放
        </button>
        <button type="button" className="btn btn--ghost" onClick={reset}>
          清空全部状态
        </button>
      </div>

      <p className="hint">
        步骤卡只做展示与核对，播放请用上方按钮；绿色为已执行、蓝框为下一步。
      </p>
      <ol className="steps">
        {DEMO_SCRIPT.map((step: DemoStep, i) => {
          const state = i < cursor ? 'done' : i === cursor ? 'current' : 'todo';
          return (
            <li key={i} className={`step step--${state}`} aria-current={state === 'current' ? 'step' : undefined}>
              <span className="step__body">
                <span className="step__title">{step.title}</span>
                <span className="step__expect">{step.expectation}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
