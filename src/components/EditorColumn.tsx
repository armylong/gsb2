import { useEffect, useRef } from 'react';
import type { LanguageCode, MessageDef, PluralCategory, SampleValues, Variant } from '../types';
import { CATEGORY_LABELS, isUsableVariant, pluralCategory, reachableCategories } from '../lib/plural';
import { renderMessage, slotUsage, validateVariant } from '../lib/template';
import { LANGUAGE_LABELS } from '../lib/labels';
import { TokenPreview } from './TokenPreview';
import { RenderedMessageView } from './RenderedMessageView';

interface Props {
  message: MessageDef;
  language: LanguageCode;
  values: SampleValues;
  focusKey: string | null;
  onTemplateChange: (language: LanguageCode, category: PluralCategory, template: string) => void;
  onAddVariant: (language: LanguageCode, category: PluralCategory) => void;
  onRemoveVariant: (language: LanguageCode, category: PluralCategory) => void;
  onRenameSlot: (slotId: string) => void;
}

const ALL_CATEGORIES: PluralCategory[] = ['zero', 'one', 'two', 'few', 'many', 'other'];

function reachable(category: PluralCategory, language: LanguageCode, plural: boolean): boolean {
  if (!plural) return category === 'other';
  return reachableCategories(language).includes(category);
}

export function EditorColumn({
  message,
  language,
  values,
  focusKey,
  onTemplateChange,
  onAddVariant,
  onRemoveVariant,
  onRenameSlot,
}: Props) {
  const variants: Variant[] = message.variants[language] ?? [];
  const offered = ALL_CATEGORIES.filter(
    (category) =>
      !variants.some((variant) => variant.category === category) &&
      reachable(category, language, message.plural),
  );
  const currentCategory = message.plural ? pluralCategory(language, values.count) : 'other';
  const rendered = renderMessage(message, language, values);
  const refs = useRef<Record<string, HTMLTextAreaElement | null>>({});

  useEffect(() => {
    if (!focusKey) return;
    refs.current[focusKey]?.closest('.variant-card')?.scrollIntoView?.({ block: 'nearest' });
  }, [focusKey]);

  const insertSlot = (category: PluralCategory, slotId: string) => {
    const key = `${language}:${category}`;
    const textarea = refs.current[key];
    const token = `{${slotId}}`;
    if (!textarea) {
      const current = variants.find((variant) => variant.category === category)?.template ?? '';
      onTemplateChange(language, category, `${current}${token}`);
      return;
    }
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    const next = `${textarea.value.slice(0, start)}${token}${textarea.value.slice(end)}`;
    onTemplateChange(language, category, next);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(start + token.length, start + token.length);
    });
  };

  return (
    <section className="editor-column" aria-label={`${LANGUAGE_LABELS[language]}（${language}）文案编辑`}>
      <header className="editor-head">
        <div>
          <h3>
            {LANGUAGE_LABELS[language]} <span className="lang-code">{language}</span>
          </h3>
          <p className="muted small">
            {variants.length} 个版本 · 数量 {values.count} 命中 {CATEGORY_LABELS[currentCategory]}
          </p>
        </div>
      </header>

      <div className="column-preview">
        <span className="preview-label">当前样例渲染</span>
        <RenderedMessageView rendered={rendered} />
      </div>

      {variants.length === 0 ? (
        <p className="empty-block">这个语言还没有任何版本。用下方「添加版本」补一个，否则整段会回退到简体中文。</p>
      ) : null}

      <div className="variant-list">
        {variants.map((variant) => {
          const check = validateVariant(message, variant);
          const usage = slotUsage(variant.template);
          const hit = variant.category === currentCategory;
          const key = `${language}:${variant.category}`;
          const focused = focusKey === key;
          return (
            <article
              key={variant.category}
              className={`variant-card${hit ? ' is-hit' : ''}${focused ? ' is-focused' : ''}`}
              data-variant-key={key}
            >
              <div className="variant-card-head">
                <div className="variant-title">
                  <span className={`variant-badge${hit ? ' is-hit' : ''}`}>{CATEGORY_LABELS[variant.category]}</span>
                  {!reachable(variant.category, language, message.plural) ? (
                    <span className="tag tag-muted">整数数量不命中 · 可作兜底</span>
                  ) : null}
                  {hit ? <span className="tag tag-live">当前数量命中</span> : null}
                  {!isUsableVariant(variant) ? <span className="tag tag-error">空正文</span> : null}
                </div>
                {variants.length > 1 ? (
                  <button
                    type="button"
                    className="link-danger"
                    onClick={() => onRemoveVariant(language, variant.category)}
                  >
                    删除版本
                  </button>
                ) : null}
              </div>

              <textarea
                ref={(node) => {
                  refs.current[key] = node;
                }}
                aria-label={`${language} ${CATEGORY_LABELS[variant.category]} 文案`}
                value={variant.template}
                spellCheck={false}
                rows={4}
                onChange={(event) => onTemplateChange(language, variant.category, event.target.value)}
              />

              <div className="insert-row" aria-label="插入替换位">
                <span className="muted small">插入：</span>
                {message.placeholders.map((placeholder) => (
                  <button
                    type="button"
                    key={placeholder.id}
                    className="insert-chip"
                    onClick={() => insertSlot(variant.category, placeholder.id)}
                  >
                    {'{'}{placeholder.id}{'}'}
                  </button>
                ))}
                <span className="muted small">· 同一替换位可重复插入，也可移动位置</span>
              </div>

              <TokenPreview template={variant.template} />

              <div className="variant-slots" aria-label="本版本替换位统计">
                {check.usage.length === 0 && check.unknownSlots.length === 0 ? (
                  <span className="muted small">没有使用任何约定替换位</span>
                ) : null}
                {check.usage.map((entry) => (
                  <button
                    type="button"
                    key={entry.id}
                    className="slot-chip"
                    title={`重命名 {${entry.id}}`}
                    onClick={() => onRenameSlot(entry.id)}
                  >
                    {'{'}{entry.id}{'}'} ×{entry.count}
                  </button>
                ))}
                {check.unknownSlots.map((name) => (
                  <button
                    type="button"
                    key={`unknown-${name}`}
                    className="slot-chip is-unknown"
                    title="未约定；点击改名"
                    onClick={() => onRenameSlot(name)}
                  >
                    {'{'}{name}{'}'} ×{usage.get(name) ?? 1} · 未约定
                  </button>
                ))}
              </div>

              {check.issues.length > 0 ? (
                <ul className="inline-issues">
                  {check.issues.map((issue, index) => (
                    <li key={`${issue.code}-${index}`} className={`issue issue-${issue.severity}`}>
                      {issue.message}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="inline-ok">这一版的结构检查通过。</p>
              )}
            </article>
          );
        })}
      </div>

      {offered.length > 0 ? (
        <div className="add-variants">
          <span className="muted small">添加会被数量命中的版本：</span>
          {offered.map((category) => (
            <button
              type="button"
              key={category}
              className="add-variant is-reachable"
              onClick={() => onAddVariant(language, category)}
            >
              + {CATEGORY_LABELS[category]}
            </button>
          ))}
          <span className="muted small add-hint">
            只列该语言整数数量会命中的类别；不同语言版本数可以不同。
          </span>
        </div>
      ) : (
        <p className="muted small">该语言已覆盖全部会命中的复数类别。</p>
      )}
    </section>
  );
}
