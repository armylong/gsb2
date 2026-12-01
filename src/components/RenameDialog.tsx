import { useEffect, useMemo, useState } from 'react';
import type { LanguageCode, MessageDef } from '../types';
import { CATEGORY_LABELS } from '../lib/plural';
import { analyzeRename, applyRename, type RenamePlan } from '../lib/rename';
import { LANGUAGE_LABELS } from '../lib/labels';

interface Props {
  message: MessageDef;
  slotId: string;
  onCancel: () => void;
  onApply: (next: MessageDef) => void;
}

export function RenameDialog({ message, slotId, onCancel, onApply }: Props) {
  const [draftName, setDraftName] = useState(slotId);
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const [touched, setTouched] = useState(false);

  const plan: RenamePlan = useMemo(
    () => analyzeRename(message, slotId, draftName),
    [message, slotId, draftName],
  );

  useEffect(() => {
    setConfirmed({});
  }, [draftName]);

  const changing = draftName.trim() !== slotId;
  const blockers = plan.blockers.filter((blocker) => changing || !blocker.includes('新旧名字相同'));
  const unconfirmedConflicts = plan.conflictKeys.filter((key) => !confirmed[key]);
  const canApply = plan.valid && changing && plan.impacts.length > 0 && unconfirmedConflicts.length === 0;

  const handleApply = () => {
    if (!canApply) return;
    const confirmedKeys = Object.keys(confirmed).filter((key) => confirmed[key]);
    const result = applyRename(message, plan, { confirmedKeys });
    onApply(result.message);
  };

  const byLanguage = plan.impacts.reduce<Record<string, typeof plan.impacts>>((acc, impact) => {
    acc[impact.language] = acc[impact.language] ?? [];
    acc[impact.language].push(impact);
    return acc;
  }, {});

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="rename-title">
        <header className="modal-head">
          <div>
            <h2 id="rename-title">重命名替换位 {'{'}{slotId}{'}'}</h2>
            <p className="muted">
              先确认影响范围。可自动确定的版本会成组改写；同一版本里已经出现新名字的，需要逐个确认。
            </p>
          </div>
          <button type="button" className="ghost" onClick={onCancel} aria-label="关闭">
            ✕
          </button>
        </header>

        <label className="field">
          <span>新名字</span>
          <div className="input-with-braces">
            <span>{'{'}</span>
            <input
              autoFocus
              value={draftName}
              onChange={(event) => {
                setTouched(true);
                setDraftName(event.target.value);
              }}
              aria-label="新替换位名"
            />
            <span>{'}'}</span>
          </div>
          <small className="muted">{touched ? '只改名字本身，花括号由界面补上。' : '修改后立即列出受影响的语言和版本。'}</small>
        </label>

        <section className="impact-summary" aria-live="polite">
          {blockers.length > 0 ? (
            <ul className="inline-issues">
              {blockers.map((blocker) => (
                <li key={blocker} className="issue issue-error">{blocker}</li>
              ))}
            </ul>
          ) : null}

          {plan.impacts.length === 0 ? (
            <p className="muted">这套消息里没有 {'{'}{slotId}{'}'} 出现，无需改名。</p>
          ) : (
            <p>
              {'{'}{slotId}{'}'} 共出现在 <strong>{plan.impacts.length}</strong> 个语言版本里
              {changing && plan.valid ? (
                <>
                  ；其中可自动改名 <strong>{plan.autoKeys.length}</strong> 个，需确认{' '}
                  <strong>{plan.conflictKeys.length}</strong> 个
                </>
              ) : null}
              。
            </p>
          )}
          {plan.unchangedLanguages.length > 0 ? (
            <p className="muted small">
              不含 {'{'}{slotId}{'}'} 的语言（不会改动）：{plan.unchangedLanguages.map((code) => LANGUAGE_LABELS[code]).join('、')}
            </p>
          ) : null}
        </section>

        <div className="impact-list" aria-label="受影响的版本">
          {(Object.keys(byLanguage) as LanguageCode[]).map((language) => (
            <section key={language} className="impact-language">
              <h3>{LANGUAGE_LABELS[language]}</h3>
              <ul>
                {byLanguage[language].map((impact) => {
                  const conflict = changing && impact.conflict !== null;
                  return (
                    <li key={impact.key} className={`impact-row${conflict ? ' is-conflict' : ''}`}>
                      <div className="impact-main">
                        <span className="variant-badge">{CATEGORY_LABELS[impact.category]}</span>
                        <span className="muted small">
                          {'{'}{slotId}{'}'} ×{impact.oldCount}
                          {!changing
                            ? ''
                            : conflict
                              ? ` · 本版本已含 {${plan.newId}} ×${impact.newCount}，需确认`
                              : ' · 可自动改名'}
                        </span>
                      </div>
                      <p className="impact-snippet" title={impact.snippet}>{impact.snippet}</p>
                      {conflict ? (
                        <label className="conflict-confirm">
                          <input
                            type="checkbox"
                            checked={Boolean(confirmed[impact.key])}
                            onChange={(event) =>
                              setConfirmed((prev) => ({ ...prev, [impact.key]: event.target.checked }))
                            }
                          />
                          确认保留这一版里已有的 {'{'}{plan.newId}{'}'}，并把 {'{'}{slotId}{'}'} 改成 {'{'}{plan.newId}{'}'}（会出现两次）
                        </label>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>

        <footer className="modal-foot">
          <p className="muted small">
            放弃修改不会动样例输入；当前姓名、数量、地址都保留。
          </p>
          <div className="modal-actions">
            <button type="button" className="ghost" onClick={onCancel}>
              放弃修改
            </button>
            <button type="button" className="primary" disabled={!canApply} onClick={handleApply}>
              {unconfirmedConflicts.length > 0
                ? `还有 ${unconfirmedConflicts.length} 处待确认`
                : '应用改名'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
