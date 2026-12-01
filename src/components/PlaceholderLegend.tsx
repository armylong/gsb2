import type { MessageDef } from '../types';
import { collectUndeclaredSlots } from '../lib/template';
import { LANGUAGE_LABELS } from '../lib/labels';

interface Props {
  message: MessageDef;
  onRename: (slotId: string) => void;
}

export function PlaceholderLegend({ message, onRename }: Props) {
  const undeclared = collectUndeclaredSlots(message);
  return (
    <section className="legend" aria-label="消息约定与可用替换位">
      <header className="section-head">
        <h2>消息约定 · 可用替换位</h2>
        <p className="muted">
          正文用 {'{slot}'} 占位；同一替换位可以调序、重复出现。普通括号「（ ）」「( )」不是替换位，会原样预览。要显示花括号本身，写 {'{{'} 与 {'}}'}。
        </p>
      </header>

      <div className="legend-grid">
        {message.placeholders.map((placeholder) => (
          <article key={placeholder.id} className="legend-card">
            <div className="legend-card-head">
              <code>{'{'}{placeholder.id}{'}'}</code>
              <span className={`tag ${placeholder.required ? 'tag-required' : 'tag-optional'}`}>
                {placeholder.required ? '必有' : '可选'}
              </span>
            </div>
            <p className="legend-label">{placeholder.label}</p>
            <p className="muted small">{placeholder.hint}</p>
            <p className="legend-fallback">
              空值缺省：
              {(Object.keys(placeholder.fallback) as Array<keyof typeof placeholder.fallback>).map((code) => (
                <span key={code} className="fallback-pair">
                  {LANGUAGE_LABELS[code]}「{placeholder.fallback[code]}」
                </span>
              ))}
            </p>
            <button type="button" className="link" onClick={() => onRename(placeholder.id)}>
              重命名这个替换位
            </button>
          </article>
        ))}
      </div>

      {undeclared.length > 0 ? (
        <div className="legend-undeclared">
          <h3>未约定的替换位</h3>
          <p className="muted small">
            这些名字不在消息约定里（多半是本地稿拼写不一致）。点击可改名合并到约定字段。
          </p>
          <ul>
            {undeclared.map((slot) => (
              <li key={slot.id}>
                <code>{'{'}{slot.id}{'}'}</code>
                <span className="muted small">
                  {' '}
                  出现在 {slot.languages.map((code) => LANGUAGE_LABELS[code]).join('、')} · {slot.categories.join('、')}
                </span>
                <button type="button" className="link" onClick={() => onRename(slot.id)}>
                  改名
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
