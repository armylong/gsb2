import { BoxId, COLOR_LABEL, COLORS, Rule, StepRule, boxTotal } from '../rule';
import { PRESET_NO_REPLACE, PRESET_REPLACE, cloneRule } from '../presets';
import { Beads } from './Beads';

interface Props {
  rule: Rule;
  onChange: (rule: Rule) => void;
}

const MAX_STEPS = 3;
const MAX_PER_COLOR = 5;

export function RuleEditor({ rule, onChange }: Props) {
  const update = (next: Rule) => onChange(next);

  const setCount = (box: BoxId, color: (typeof COLORS)[number], delta: number) => {
    const next = cloneRule(rule);
    next.boxes[box][color] = Math.max(
      0,
      Math.min(MAX_PER_COLOR, next.boxes[box][color] + delta),
    );
    update(next);
  };

  const setStep = (idx: number, patch: Partial<StepRule>) => {
    const next = cloneRule(rule);
    next.steps[idx] = { ...next.steps[idx], ...patch };
    update(next);
  };

  const addStep = () => {
    if (rule.steps.length >= MAX_STEPS) return;
    const next = cloneRule(rule);
    next.steps.push({
      box: 'A',
      follow: { red: 'A', blue: 'A', green: 'A' },
      replace: true,
    });
    update(next);
  };

  const removeStep = () => {
    if (rule.steps.length <= 1) return;
    const next = cloneRule(rule);
    next.steps.pop();
    update(next);
  };

  const emptyBoxes =
    boxTotal(rule.boxes.A) === 0 && boxTotal(rule.boxes.B) === 0;

  return (
    <section className="panel">
      <h2>1 · 编一条抽取规则</h2>

      <div className="preset-row">
        <button onClick={() => update(cloneRule(PRESET_REPLACE))}>
          样例一：第 2 步放回
        </button>
        <button onClick={() => update(cloneRule(PRESET_NO_REPLACE))}>
          样例二：第 2 步不放回（会走到空盒）
        </button>
        <span className="hint">两套样例只差第 2 步的一次放回</span>
      </div>

      <div className="boxes-row">
        {(['A', 'B'] as BoxId[]).map((id) => (
          <div key={id} className="box-card">
            <div className="box-title">
              盒 {id} <Beads box={rule.boxes[id]} />
            </div>
            {COLORS.map((c) => (
              <div key={c} className="count-row">
                <span className="count-label">{COLOR_LABEL[c]}珠</span>
                <button onClick={() => setCount(id, c, -1)} disabled={rule.boxes[id][c] === 0}>
                  −
                </button>
                <span className="count-num">{rule.boxes[id][c]}</span>
                <button
                  onClick={() => setCount(id, c, 1)}
                  disabled={rule.boxes[id][c] >= MAX_PER_COLOR}
                >
                  ＋
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
      {emptyBoxes && <p className="warn">两个盒子都是空的，至少放一颗珠子。</p>}

      <div className="steps-list">
        {rule.steps.map((s, i) => (
          <div key={i} className="step-card">
            <div className="step-title">第 {i + 1} 步</div>
            <label>
              从
              <select
                value={s.box}
                onChange={(e) =>
                  setStep(i, { box: e.target.value as StepRule['box'] })
                }
              >
                <option value="A">盒 A</option>
                <option value="B">盒 B</option>
                {i > 0 && <option value="byPrev">按上一步的颜色换盒</option>}
              </select>
              抽一颗，
              <select
                value={s.replace ? 'yes' : 'no'}
                onChange={(e) => setStep(i, { replace: e.target.value === 'yes' })}
              >
                <option value="yes">放回</option>
                <option value="no">拿在手里（不放回）</option>
              </select>
            </label>
            {s.box === 'byPrev' && (
              <div className="follow-grid">
                {COLORS.map((c) => (
                  <label key={c}>
                    上一步{COLOR_LABEL[c]} →
                    <select
                      value={s.follow[c]}
                      onChange={(e) => {
                        const follow = { ...s.follow, [c]: e.target.value as BoxId };
                        setStep(i, { follow });
                      }}
                    >
                      <option value="A">盒 A</option>
                      <option value="B">盒 B</option>
                    </select>
                  </label>
                ))}
              </div>
            )}
          </div>
        ))}
        <div className="step-buttons">
          <button onClick={addStep} disabled={rule.steps.length >= MAX_STEPS}>
            ＋ 加一步
          </button>
          <button onClick={removeStep} disabled={rule.steps.length <= 1}>
            − 去掉最后一步
          </button>
          <span className="hint">最多 {MAX_STEPS} 步</span>
        </div>
      </div>
    </section>
  );
}
