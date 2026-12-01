import { useMemo, useState } from 'react';
import type { LanguageCode, SampleValues } from '../types';
import { buildChecklist } from '../lib/import';
import { LANGUAGE_SHORT } from '../lib/labels';

interface Props {
  currentMessageId: string;
  currentLanguage: LanguageCode;
  currentValues: SampleValues;
  onJump: (step: { messageId: string; language: LanguageCode; values: SampleValues }) => void;
}

export function ChecklistPanel({ currentMessageId, currentLanguage, currentValues, onJump }: Props) {
  const steps = useMemo(() => buildChecklist(), []);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState(true);
  const groups = Array.from(new Set(steps.map((step) => step.group)));
  const doneCount = steps.filter((step) => done[step.id]).length;

  return (
    <section className="checklist" aria-label="点击核对清单">
      <header className="checklist-head">
        <div>
          <h2>一步一步核对</h2>
          <p className="muted">
            每一步都自带样例值。点「跳过去核对」会切到对应消息与语言，并填入该步的姓名、数量、地址。
          </p>
        </div>
        <div className="checklist-progress">
          <span className="count count-muted">
            {doneCount} / {steps.length} 已核对
          </span>
          <button type="button" className="ghost small" onClick={() => setOpen((value) => !value)}>
            {open ? '收起' : '展开'}
          </button>
        </div>
      </header>

      {open ? (
        <div className="checklist-groups">
          {groups.map((group) => (
            <section key={group} className="checklist-group">
              <h3>{group}</h3>
              <ol className="checklist-steps">
                {steps
                  .filter((step) => step.group === group)
                  .map((step) => {
                    const isDone = Boolean(done[step.id]);
                    const atThisStep =
                      currentMessageId === step.messageId &&
                      currentLanguage === step.language &&
                      currentValues.name === step.values.name &&
                      currentValues.count === step.values.count &&
                      currentValues.address === step.values.address;
                    return (
                      <li key={step.id} className={`checklist-step${isDone ? ' is-done' : ''}${atThisStep ? ' is-current' : ''}`}>
                        <label className="checklist-check">
                          <input
                            type="checkbox"
                            checked={isDone}
                            onChange={(event) =>
                              setDone((prev) => ({ ...prev, [step.id]: event.target.checked }))
                            }
                            aria-label={`标记已核对：${step.title}`}
                          />
                          <span className="checklist-title">{step.title}</span>
                        </label>
                        <p className="checklist-detail">{step.detail}</p>
                        <div className="checklist-meta">
                          <span className="tag tag-muted tag-sample" title={step.values.name}>
                            样例：{step.values.name} / {step.values.count} /{' '}
                            {step.values.address.trim() || '（空地址）'}
                          </span>
                          <button
                            type="button"
                            className="link"
                            onClick={() =>
                              onJump({
                                messageId: step.messageId,
                                language: step.language,
                                values: step.values,
                              })
                            }
                          >
                            跳过去核对（{LANGUAGE_SHORT[step.language]}）
                          </button>
                          {atThisStep ? <span className="tag tag-live">当前就在这一步</span> : null}
                        </div>
                      </li>
                    );
                  })}
              </ol>
            </section>
          ))}
        </div>
      ) : null}
    </section>
  );
}
