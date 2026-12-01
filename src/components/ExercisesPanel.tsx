import { useState } from 'react';
import type { BoardDef, ValveStates } from '../types';
import { EXERCISES } from '../data/exercises';

interface Props {
  board: BoardDef;
  onStart: (setup: Record<string, ValveStates[string]>, outletId: string) => void;
}

export function ExercisesPanel({ board, onStart }: Props) {
  const [openId, setOpenId] = useState<string | null>(null);
  const list = EXERCISES.filter((e) => e.boardId === board.id);

  return (
    <section className="panel exercises">
      <h2>易看漏工况练习</h2>
      <p className="hint">每题都先把阀位摆好，再让学生预测、动手验证。答案默认折叠。</p>
      <div className="exercise-list">
        {list.map((e) => (
          <article key={e.id} className={`exercise-card ${openId === e.id ? 'open' : ''}`}>
            <button className="exercise-head" onClick={() => setOpenId(openId === e.id ? null : e.id)}>
              <span>{e.title}</span>
              <span className="chevron">{openId === e.id ? '收起 ▲' : '展开 ▼'}</span>
            </button>
            {openId === e.id && (
              <div className="exercise-body">
                <p className="trap-line">⚠ 容易看漏：{e.trap}</p>
                <p>{e.question}</p>
                <details>
                  <summary>查看参考答案</summary>
                  <p className="answer-line">{e.answer}</p>
                </details>
                <button
                  className="primary-btn small"
                  onClick={() => onStart(e.setup, e.focusOutlet)}
                >
                  按此题摆好阀位并定位出口
                </button>
              </div>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
