import { useEffect, useMemo, useRef } from 'react';
import type {
  DraftState,
  LabelDoc,
  LangCode,
  PreviewKind,
  PreviewSettings,
} from './types';
import { DEFAULT_SETTINGS, buildSampleDoc } from './sampleData';
import { usePersistedDraft } from './hooks/usePersistedDraft';
import {
  addFootnote,
  addParagraphGroup,
  ensureParagraph,
  moveParagraphGroup,
  removeFootnote,
  removeParagraphGroup,
  updateFootnoteText,
  updateParagraphText,
  updateTitle,
} from './domain/docOps';
import { alignDoc, validateDoc } from './domain/validation';
import { buildExportHtml, downloadHtml, downloadJson } from './domain/exporter';
import { Editor, type TextareaRegistry } from './components/Editor';
import { IssuePanel } from './components/IssuePanel';
import { LabelPanel } from './components/LabelPanel';
import { SettingsBar } from './components/SettingsBar';

const PREVIEW_KINDS: PreviewKind[] = ['landscape', 'portrait', 'phone'];

function initialDraft(): DraftState {
  const doc = buildSampleDoc();
  return {
    doc,
    settings: DEFAULT_SETTINGS,
    selectedParagraphId: doc.docs.zh.paragraphs[0]?.id ?? null,
  };
}

export function App() {
  const { state, setState, reset } = usePersistedDraft(initialDraft());
  const { doc, settings, selectedParagraphId } = state;

  // 内容/设置每次变更都驱动预览重新测量
  const revisionRef = useRef(0);
  const revisionKey = JSON.stringify({ doc, settings });
  const revision = useMemo(() => {
    revisionRef.current += 1;
    return revisionRef.current;
    // revisionKey 为实际依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revisionKey]);

  // textarea 注册表：溢出提示点击后可直接聚焦并全选完整编辑文本
  const textareas = useRef(new Map<string, HTMLTextAreaElement>());
  const registry: TextareaRegistry = useMemo(
    () => ({
      register:
        (lang: LangCode, id: string) =>
        (el: HTMLTextAreaElement | null) => {
          const k = `${lang}:${id}`;
          if (el) textareas.current.set(k, el);
          else textareas.current.delete(k);
        },
      get: (lang: LangCode, id: string) =>
        textareas.current.get(`${lang}:${id}`) ?? null,
    }),
    [],
  );

  const patchDoc = (updater: (d: LabelDoc) => LabelDoc) => {
    setState((prev) => ({ ...prev, doc: updater(prev.doc) }));
  };

  const patchSettings = (next: PreviewSettings) => {
    setState((prev) => ({ ...prev, settings: next }));
  };

  const selectParagraph = (id: string) => {
    setState((prev) =>
      prev.selectedParagraphId === id
        ? prev
        : { ...prev, selectedParagraphId: id },
    );
  };

  /** 从预览/问题清单跳回编辑器：缺段先补建，再聚焦并全选完整文本 */
  const jumpToParagraph = (lang: LangCode, id: string) => {
    setState((prev) => {
      const exists = prev.doc.docs[lang].paragraphs.some((p) => p.id === id);
      return {
        ...prev,
        doc: exists ? prev.doc : ensureParagraph(prev.doc, lang, id),
        selectedParagraphId: id,
      };
    });
    requestAnimationFrame(() => {
      const ta = registry.get(lang, id);
      if (ta) {
        ta.focus();
        ta.select();
        ta.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    });
  };

  const handleTextChange = (lang: LangCode, id: string, text: string) => {
    patchDoc((d) => {
      const exists = d.docs[lang].paragraphs.some((p) => p.id === id);
      const ensured = exists ? d : ensureParagraph(d, lang, id);
      return updateParagraphText(ensured, lang, id, text);
    });
  };

  const handleAddGroup = () => {
    let newId = '';
    setState((prev) => {
      const r = addParagraphGroup(prev.doc);
      newId = r.id;
      return { ...prev, doc: r.doc, selectedParagraphId: r.id };
    });
    requestAnimationFrame(() => {
      const ta = registry.get('zh', newId);
      ta?.focus();
    });
  };

  const handleMove = (id: string, delta: -1 | 1) =>
    patchDoc((d) => moveParagraphGroup(d, id, delta));

  const handleRemove = (id: string) => {
    setState((prev) => {
      const next = removeParagraphGroup(prev.doc, id);
      const selected =
        prev.selectedParagraphId === id
          ? next.docs.zh.paragraphs[0]?.id ?? null
          : prev.selectedParagraphId;
      return { ...prev, doc: next, selectedParagraphId: selected };
    });
  };

  const handleAddFootnote = (lang: LangCode, paragraphId: string) =>
    patchDoc((d) => addFootnote(d, lang, paragraphId).doc);

  const handleAlign = () => patchDoc((d) => alignDoc(d, 'zh'));

  // Alt+1/2/3 把焦点切到对应预览的溢出提示（纯键盘核对）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      const idx = ['1', '2', '3'].indexOf(e.key);
      if (idx === -1) return;
      const kind = PREVIEW_KINDS[idx];
      const badge = document.querySelector<HTMLButtonElement>(
        `[data-testid="overflow-badge-${kind}"]`,
      );
      const frame = document.querySelector<HTMLElement>(
        `[data-testid="panel-${kind}"]`,
      );
      e.preventDefault();
      (badge && !badge.disabled ? badge : frame)?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const issues = useMemo(() => validateDoc(doc), [doc]);

  return (
    <div className="app">
      <header className="app-header">
        <h1>双语展厅说明牌排版核对台</h1>
        <p className="marker-legend">
          文本标记：<code>{'{{不可断开的短语}}'}</code>{' '}
          <code>{'<<允许任意位置断开的长词>>'}</code>{' '}
          <code>[[fn:脚注id]]</code> 脚注号（随段落成组移动，按当前顺序自动从 1
          重新编号）。Alt+1/2/3 切换横屏/竖屏/手机预览焦点。
        </p>
      </header>

      <SettingsBar
        settings={settings}
        onChange={patchSettings}
        onExportHtml={() =>
          downloadHtml(
            `${doc.exhibit.code || 'label'}-preview.html`,
            buildExportHtml(state),
          )
        }
        onExportJson={() =>
          downloadJson(`${doc.exhibit.code || 'label'}-draft.json`, state)
        }
        onResetSample={() => reset(initialDraft())}
      />

      <IssuePanel
        issues={issues}
        onJump={jumpToParagraph}
        onAlign={handleAlign}
      />

      <main className="layout">
        <section className="layout-editor" aria-label="双语段落编辑区">
          <Editor
            doc={doc}
            selectedId={selectedParagraphId}
            onSelect={selectParagraph}
            onTextChange={handleTextChange}
            onTitleChange={(lang, title) =>
              patchDoc((d) => updateTitle(d, lang, title))
            }
            onFootnoteText={(lang, pid, fid, text) =>
              patchDoc((d) => updateFootnoteText(d, lang, pid, fid, text))
            }
            onAddFootnote={handleAddFootnote}
            onRemoveFootnote={(lang, pid, fid) =>
              patchDoc((d) => removeFootnote(d, lang, pid, fid))
            }
            onAddGroup={handleAddGroup}
            onRemoveGroup={handleRemove}
            onMoveGroup={handleMove}
            registry={registry}
          />
        </section>

        <section className="layout-previews" aria-label="三种宽度实时预览">
          {PREVIEW_KINDS.map((kind) => (
            <LabelPanel
              key={kind}
              kind={kind}
              title={doc.exhibit.name}
              doc={doc}
              settings={settings}
              revision={revision}
              selectedParagraphId={selectedParagraphId}
              onJumpToParagraph={jumpToParagraph}
            />
          ))}
        </section>
      </main>
    </div>
  );
}
