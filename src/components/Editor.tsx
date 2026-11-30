import type { LabelDoc, LangCode } from '../types';
import { LANGS, LANG_ORDER } from '../types';
import {
  orderedGroupIds,
} from '../domain/docOps';

export interface TextareaRegistry {
  register: (
    lang: LangCode,
    id: string,
  ) => (el: HTMLTextAreaElement | null) => void;
  get: (lang: LangCode, id: string) => HTMLTextAreaElement | null;
}

interface Props {
  doc: LabelDoc;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onTextChange: (lang: LangCode, id: string, text: string) => void;
  onTitleChange: (lang: LangCode, title: string) => void;
  onFootnoteText: (
    lang: LangCode,
    paragraphId: string,
    footnoteId: string,
    text: string,
  ) => void;
  onAddFootnote: (lang: LangCode, paragraphId: string) => void;
  onRemoveFootnote: (
    lang: LangCode,
    paragraphId: string,
    footnoteId: string,
  ) => void;
  onAddGroup: () => void;
  onRemoveGroup: (id: string) => void;
  onMoveGroup: (id: string, delta: -1 | 1) => void;
  registry: TextareaRegistry;
}

export function Editor(props: Props) {
  const {
    doc,
    selectedId,
    onSelect,
    onTextChange,
    onTitleChange,
    onFootnoteText,
    onAddFootnote,
    onRemoveFootnote,
    onAddGroup,
    onRemoveGroup,
    onMoveGroup,
    registry,
  } = props;

  const groupIds = orderedGroupIds(doc);
  const selectedIndex = selectedId ? groupIds.indexOf(selectedId) : -1;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!selectedId) return;
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      onMoveGroup(selectedId, e.key === 'ArrowUp' ? -1 : 1);
    } else if (e.altKey && e.key === 'Enter') {
      e.preventDefault();
      onAddGroup();
    } else if (e.altKey && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      onRemoveGroup(selectedId);
    }
  };

  return (
    <div className="editor" onKeyDown={handleKeyDown}>
      <div className="editor-titles">
        {LANG_ORDER.map((lang) => (
          <label key={lang} className="title-field" dir={LANGS[lang].dir}>
            <span className="field-label">{LANGS[lang].label} · 标题</span>
            <textarea
              rows={2}
              value={doc.docs[lang].title}
              data-testid={`title-${lang}`}
              onChange={(e) => onTitleChange(lang, e.target.value)}
            />
          </label>
        ))}
      </div>

      <div className="editor-groups" role="list" aria-label="段落组列表">
        {groupIds.map((id, index) => {
          const selected = id === selectedId;
          return (
            <fieldset
              key={id}
              role="listitem"
              className={['group', selected ? 'group-selected' : '']
                .filter(Boolean)
                .join(' ')}
              data-testid={`group-${id}`}
              aria-current={selected ? 'true' : undefined}
            >
              <legend className="group-legend">
                <button
                  type="button"
                  className="group-select"
                  data-testid={`select-${id}`}
                  onClick={() => onSelect(id)}
                  aria-pressed={selected}
                >
                  段落组 {index + 1}
                  {selected ? '（已选中）' : ''} · {id}
                </button>
                <span className="group-actions">
                  <button
                    type="button"
                    disabled={index === 0}
                    onClick={() => onMoveGroup(id, -1)}
                    aria-label={`上移段落组 ${index + 1}`}
                  >
                    ↑ 上移
                  </button>
                  <button
                    type="button"
                    disabled={index === groupIds.length - 1}
                    onClick={() => onMoveGroup(id, 1)}
                    aria-label={`下移段落组 ${index + 1}`}
                  >
                    ↓ 下移
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveGroup(id)}
                    aria-label={`删除段落组 ${index + 1}`}
                  >
                    删除
                  </button>
                </span>
              </legend>

              <div className="group-langs">
                {LANG_ORDER.map((lang) => {
                  const p = doc.docs[lang].paragraphs.find(
                    (q) => q.id === id,
                  );
                  return (
                    <div className="lang-col" key={lang} dir={LANGS[lang].dir}>
                      <div className="field-label">
                        {LANGS[lang].label}
                        {!p || p.text.trim() === '' ? (
                          <span className="missing-tag" data-testid={`missing-${lang}-${id}`}>
                            缺段
                          </span>
                        ) : null}
                      </div>
                      {p ? (
                        <>
                          <textarea
                            ref={registry.register(lang, id)}
                            rows={4}
                            className="para-textarea"
                            data-testid={`textarea-${lang}-${id}`}
                            aria-label={`${LANGS[lang].label}段落 ${index + 1} 正文`}
                            value={p.text}
                            onFocus={() => onSelect(id)}
                            onChange={(e) =>
                              onTextChange(lang, id, e.target.value)
                            }
                          />
                          <div className="fn-editor">
                            {p.footnotes.map((fn) => (
                              <div className="fn-row" key={fn.id}>
                                <span className="fn-mark">脚注 {fn.id}</span>
                                <textarea
                                  rows={2}
                                  aria-label={`${LANGS[lang].label}段落 ${index + 1} 脚注 ${fn.id} 内容`}
                                  data-testid={`fntext-${lang}-${fn.id}`}
                                  value={fn.text}
                                  onChange={(e) =>
                                    onFootnoteText(lang, id, fn.id, e.target.value)
                                  }
                                />
                                <button
                                  type="button"
                                  onClick={() => onRemoveFootnote(lang, id, fn.id)}
                                  aria-label="删除该脚注"
                                >
                                  删脚注
                                </button>
                              </div>
                            ))}
                            <button
                              type="button"
                              className="add-fn"
                              onClick={() => onAddFootnote(lang, id)}
                            >
                              + 添加脚注（正文末尾插入编号）
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className="missing-actions">
                          <em>该语言缺少此段落</em>
                          <button
                            type="button"
                            data-testid={`create-missing-${lang}-${id}`}
                            onClick={() => {
                              onSelect(id);
                              onTextChange(lang, id, '');
                            }}
                          >
                            补建空段
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
      </div>

      <div className="editor-footer">
        <button type="button" className="add-group" onClick={onAddGroup}>
          + 新增段落组
        </button>
        <span className="kbd-hint" aria-live="polite">
          快捷键（焦点在编辑区时）：Alt+↑/↓ 成组移动{selectedIndex >= 0 ? `（当前第 ${selectedIndex + 1} 组）` : ''}，Alt+Enter
          新增组，Alt+Backspace 删除选中组
        </span>
      </div>
    </div>
  );
}
