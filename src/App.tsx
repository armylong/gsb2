import { useMemo, useRef, useState } from 'react';
import type {
  LanguageCode,
  MessageDef,
  PendingField,
  PluralCategory,
  SampleField,
  SampleValues,
} from './types';
import { LANGUAGES, SAMPLE_PRESETS, createInitialMessages } from './data/messages';
import { auditMessage } from './lib/template';
import type { FieldCheck } from './lib/import';
import { MessagePicker } from './components/MessagePicker';
import { SamplePanel } from './components/SamplePanel';
import { PlaceholderLegend } from './components/PlaceholderLegend';
import { EditorColumn } from './components/EditorColumn';
import { AuditPanel } from './components/AuditPanel';
import { RenameDialog } from './components/RenameDialog';
import { ChecklistPanel } from './components/ChecklistPanel';

interface ImportSnapshot {
  label: string;
  checks: FieldCheck[];
  ignoredKeys: string[];
}

export default function App() {
  const [messages, setMessages] = useState<MessageDef[]>(createInitialMessages);
  const [activeId, setActiveId] = useState('booking-confirmed');
  const [values, setValues] = useState<SampleValues>(SAMPLE_PRESETS[0].values);
  const [countText, setCountText] = useState(String(SAMPLE_PRESETS[0].values.count));
  const [pending, setPending] = useState<PendingField[]>([]);
  const [importSnapshot, setImportSnapshot] = useState<ImportSnapshot | null>(null);
  const [activePresetId, setActivePresetId] = useState<string | null>(SAMPLE_PRESETS[0].id);
  const [renameSlot, setRenameSlot] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [activeLanguage, setActiveLanguage] = useState<LanguageCode>('zh-CN');
  const mainRef = useRef<HTMLElement | null>(null);
  const [auditVisible, setAuditVisible] = useState(true);

  const message = useMemo(
    () => messages.find((item) => item.id === activeId) ?? messages[0],
    [messages, activeId],
  );
  const report = useMemo(() => auditMessage(message), [message]);

  const updateMessage = (next: MessageDef) => {
    setMessages((prev) => prev.map((item) => (item.id === next.id ? next : item)));
  };

  const changeTemplate = (language: LanguageCode, category: PluralCategory, template: string) => {
    updateMessage({
      ...message,
      variants: {
        ...message.variants,
        [language]: (message.variants[language] ?? []).map((variant) =>
          variant.category === category ? { ...variant, template } : variant,
        ),
      },
    });
  };

  const addVariant = (language: LanguageCode, category: PluralCategory) => {
    updateMessage({
      ...message,
      variants: {
        ...message.variants,
        [language]: [...(message.variants[language] ?? []), { category, template: '' }],
      },
    });
  };

  const removeVariant = (language: LanguageCode, category: PluralCategory) => {
    updateMessage({
      ...message,
      variants: {
        ...message.variants,
        [language]: (message.variants[language] ?? []).filter((variant) => variant.category !== category),
      },
    });
  };

  const changeField = (field: SampleField, raw: string) => {
    setActivePresetId(null);
    if (field === 'count') {
      const digits = raw.replace(/\D/g, '').slice(0, 6);
      setCountText(digits);
      setValues((prev) => ({ ...prev, count: digits === '' ? 0 : Number(digits) }));
    } else {
      setValues((prev) => ({ ...prev, [field]: raw }));
    }
    setPending((prev) => prev.filter((entry) => entry.field !== field));
  };

  const applyPreset = (preset: (typeof SAMPLE_PRESETS)[number]) => {
    setValues(preset.values);
    setCountText(String(preset.values.count));
    setPending([]);
    setImportSnapshot(null);
    setActivePresetId(preset.id);
  };

  const handleImport = (result: {
    accepted: Partial<SampleValues>;
    pending: PendingField[];
    checks: FieldCheck[];
    label: string;
    ignoredKeys: string[];
  }) => {
    setValues((prev) => ({
      name: result.accepted.name ?? prev.name,
      count: result.accepted.count ?? prev.count,
      address: result.accepted.address ?? prev.address,
    }));
    if (result.accepted.count !== undefined) setCountText(String(result.accepted.count));
    setPending(result.pending);
    setImportSnapshot({ label: result.label, checks: result.checks, ignoredKeys: result.ignoredKeys });
    setActivePresetId(null);
  };

  const discardPending = (field: SampleField) => {
    setPending((prev) => prev.filter((entry) => entry.field !== field));
  };

  const jumpToChecklistStep = (step: {
    messageId: string;
    language: LanguageCode;
    values: SampleValues;
  }) => {
    setActiveId(step.messageId);
    setValues(step.values);
    setCountText(String(step.values.count));
    setPending([]);
    setActivePresetId(null);
    setImportSnapshot(null);
    setFocusKey(null);
    setActiveLanguage(step.language);
    mainRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  const jumpToVariant = (language: LanguageCode, category: string) => {
    setFocusKey(`${language}:${category}`);
    setActiveLanguage(language);
    requestAnimationFrame(() => {
      document
        .querySelector(`[data-variant-key="${language}:${category}"]`)
        ?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    });
  };

  return (
    <div className="app">
      <header className="app-head">
        <div>
          <h1>译本 · 多语言消息文案试用台</h1>
          <p className="muted">
            并排编辑各语言的本地稿，用真实样例渲染。同一替换位可调序、可重复；普通括号原样保留。
          </p>
        </div>
        <div className="app-head-actions">
          <button
            type="button"
            className={`ghost${auditVisible ? ' is-active' : ''}`}
            onClick={() => setAuditVisible((value) => !value)}
          >
            {auditVisible ? '隐藏全量检查' : '显示全量检查'}
          </button>
        </div>
      </header>

      <div className="app-body">
        <aside className="sidebar">
          <MessagePicker messages={messages} activeId={message.id} onPick={setActiveId} />
          <SamplePanel
            values={values}
            countText={countText}
            activePresetId={activePresetId}
            pending={pending}
            lastChecks={importSnapshot?.checks ?? []}
            lastLabel={importSnapshot?.label ?? null}
            ignoredKeys={importSnapshot?.ignoredKeys ?? []}
            onChange={changeField}
            onPreset={applyPreset}
            onImport={handleImport}
            onPendingDiscard={discardPending}
          />
        </aside>

        <main className="main" ref={mainRef}>
          <section className="message-head">
            <div>
              <h2>{message.title}</h2>
              <p className="muted">{message.blurb}</p>
            </div>
            <span className={`tag ${message.plural ? 'tag-live' : 'tag-muted'}`}>
              {message.plural ? '正文随数量切换' : '单版本正文'}
            </span>
          </section>

          <PlaceholderLegend message={message} onRename={setRenameSlot} />

          <div className="editor-grid">
            {LANGUAGES.map((language) => (
              <EditorColumn
                key={language.code}
                message={message}
                language={language.code}
                values={values}
                focusKey={focusKey}
                onTemplateChange={changeTemplate}
                onAddVariant={addVariant}
                onRemoveVariant={removeVariant}
                onRenameSlot={setRenameSlot}
              />
            ))}
          </div>

          {auditVisible ? (
            <AuditPanel
              report={report}
              message={message}
              values={values}
              activeCount={values.count}
              onInspectVariant={jumpToVariant}
            />
          ) : null}

          <ChecklistPanel
            currentMessageId={message.id}
            currentLanguage={activeLanguage}
            currentValues={values}
            onJump={jumpToChecklistStep}
          />
        </main>
      </div>

      {renameSlot ? (
        <RenameDialog
          message={message}
          slotId={renameSlot}
          onCancel={() => setRenameSlot(null)}
          onApply={(next) => {
            updateMessage(next);
            setRenameSlot(null);
          }}
        />
      ) : null}
    </div>
  );
}
