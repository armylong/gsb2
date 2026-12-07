import { useEffect, useMemo, useRef, useState } from 'react';
import type { Baseline, Doc, DocWarning, HeadingBlock, LogEntry } from './types';
import { DOCS } from './data';
import { affectedAfter, diffBaseline, flattenHeadings, validateDoc } from './model';
import Outline from './components/Outline';
import BodyView from './components/BodyView';
import Inspector from './components/Inspector';
import Warnings from './components/Warnings';
import DiffPanel from './components/DiffPanel';
import LogPanel from './components/LogPanel';

const BASELINE_KEY = 'hp-baselines';

function loadBaselines(): Record<string, Baseline> {
  try {
    return JSON.parse(localStorage.getItem(BASELINE_KEY) ?? '{}') as Record<string, Baseline>;
  } catch {
    return {};
  }
}

export default function App() {
  const [docs, setDocs] = useState<Doc[]>(() => structuredClone(DOCS));
  const [activeDocId, setActiveDocId] = useState(DOCS[0].id);
  const doc = docs.find((d) => d.id === activeDocId) ?? docs[0];

  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});
  const isCollapsed = (id: string) => collapsedMap[id] ?? true;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [affected, setAffected] = useState<string[]>([]);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [baselines, setBaselines] = useState<Record<string, Baseline>>(loadBaselines);
  const [showDiff, setShowDiff] = useState(false);
  const [resolved, setResolved] = useState<DocWarning[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);

  const headingRefs = useRef(new Map<string, HTMLElement>());
  const collapseRefs = useRef(new Map<string, HTMLElement>());
  const outlineRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingJump = useRef<string | null>(null);
  const prevWarnings = useRef<DocWarning[]>([]);

  const warnings = useMemo(() => validateDoc(doc), [doc]);
  const flatHeadings = useMemo(() => flattenHeadings(doc), [doc]);
  const selected = selectedId ? flatHeadings.find((h) => h.id === selectedId) ?? null : null;
  const affectedHeadings = affected
    .map((id) => flatHeadings.find((h) => h.id === id))
    .filter((h): h is NonNullable<typeof h> => Boolean(h));

  // 提示消失 → 进入“已解决”，便于确认修好了哪条
  useEffect(() => {
    const nowIds = new Set(warnings.map((w) => w.id));
    const gone = prevWarnings.current.filter((w) => !nowIds.has(w.id));
    if (gone.length) {
      setResolved((r) => [...gone.filter((g) => !r.some((x) => x.id === g.id)), ...r]);
    }
    prevWarnings.current = warnings;
  }, [warnings]);

  // 切换稿件时重置提示跟踪与选中态
  useEffect(() => {
    prevWarnings.current = [];
    setResolved([]);
    setSelectedId(null);
    setAffected([]);
  }, [activeDocId]);

  // 折叠状态变化后完成挂起的跳转（目标标题可能刚随展开出现）
  useEffect(() => {
    if (pendingJump.current) {
      const id = pendingJump.current;
      pendingJump.current = null;
      doScroll(id);
    }
  }, [collapsedMap]);

  const pushLog = (e: Omit<LogEntry, 'seq' | 'time' | 'docId'>) =>
    setLog((l) => [...l, { seq: l.length + 1, time: new Date().toLocaleTimeString(), docId: doc.id, ...e }]);

  function doScroll(id: string) {
    const el = headingRefs.current.get(id);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.focus({ preventScroll: true });
    setFlashId(id);
    window.setTimeout(() => setFlashId((f) => (f === id ? null : f)), 1500);
  }

  /** 提纲/提示 → 正文：目标在折叠区内时先展开再定位 */
  const jumpToHeading = (id: string) => {
    setSelectedId(id);
    const h = flatHeadings.find((f) => f.id === id);
    if (h?.collapseId && isCollapsed(h.collapseId)) {
      pendingJump.current = id;
      setCollapsedMap((c) => ({ ...c, [h.collapseId!]: false }));
      return;
    }
    doScroll(id);
  };

  /** 正文标题上 Esc → 焦点回到提纲对应条目 */
  const backToOutline = (id: string) => {
    const btn = outlineRefs.current.get(id);
    if (btn) {
      btn.scrollIntoView({ block: 'nearest' });
      btn.focus();
    }
  };

  /** 折叠开关：切换后把开关本身保持在视口内，定位不跳飞 */
  const toggleCollapse = (id: string) => {
    setCollapsedMap((c) => ({ ...c, [id]: !isCollapsed(id) }));
    requestAnimationFrame(() => {
      collapseRefs.current.get(id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    pushLog({ type: 'expand', detail: `${isCollapsed(id) ? '展开' : '收起'}折叠区` });
  };

  const updateHeading = (id: string, patch: { fontSize?: number; outlineLevel?: number }) => {
    const mapBlocks = (d: Doc): Doc => ({
      ...d,
      blocks: d.blocks.map((b) => {
        if (b.kind === 'heading' && b.id === id) return { ...b, ...patch };
        if (b.kind === 'collapse') {
          return { ...b, children: b.children.map((c) => (c.kind === 'heading' && c.id === id ? { ...c, ...patch } : c)) };
        }
        return b;
      }),
    });
    const newDocs = docs.map((d) => (d.id === doc.id ? mapBlocks(d) : d));
    setDocs(newDocs);
    const newDoc = newDocs.find((d) => d.id === doc.id)!;
    const aff = affectedAfter(newDoc, id);
    setAffected(aff);
    const h = flattenHeadings(newDoc).find((x) => x.id === id);
    if (patch.fontSize !== undefined) {
      pushLog({ type: 'fontSize', headingId: id, headingText: h?.text, detail: `字号改为 ${patch.fontSize}px` });
    }
    if (patch.outlineLevel !== undefined) {
      pushLog({
        type: 'level',
        headingId: id,
        headingText: h?.text,
        detail: `提纲层级改为 H${patch.outlineLevel}，带动 ${aff.length} 个后续小节`,
      });
    }
  };

  const saveBaseline = () => {
    const b: Baseline = {
      docId: doc.id,
      savedAt: new Date().toISOString(),
      headings: flatHeadings.map((h) => ({
        id: h.id,
        text: h.text,
        fontSize: h.fontSize,
        outlineLevel: h.outlineLevel,
        region: h.region,
      })),
    };
    const next = { ...baselines, [doc.id]: b };
    setBaselines(next);
    localStorage.setItem(BASELINE_KEY, JSON.stringify(next));
    pushLog({ type: 'baseline', detail: `保存基准（${b.headings.length} 个标题）` });
  };

  /** 在正文末尾插入一个与首条标题同名的新标题（新 id），验证对照仍按原条目匹配 */
  const insertDuplicate = () => {
    const first = flatHeadings.find((h) => h.region === 'main');
    if (!first) return;
    const newH: HeadingBlock = {
      id: `h-${Date.now()}`,
      kind: 'heading',
      region: 'main',
      text: first.text,
      fontSize: 18,
      outlineLevel: 2,
    };
    setDocs((ds) => ds.map((d) => (d.id === doc.id ? { ...d, blocks: [...d.blocks, newH] } : d)));
    pushLog({ type: 'insert', headingId: newH.id, headingText: newH.text, detail: `插入与「${first.text}」同名的新标题` });
  };

  const exportLog = () => {
    const payload = {
      doc: doc.title,
      docId: doc.id,
      exportedAt: new Date().toISOString(),
      entries: log.filter((e) => e.docId === doc.id),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `revision-log-${doc.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const baseline = baselines[doc.id] ?? null;

  return (
    <div className="app">
      <header className="topbar">
        <strong>培训稿标题审阅</strong>
        <div className="doc-tabs" role="tablist">
          {docs.map((d) => (
            <button
              key={d.id}
              role="tab"
              aria-selected={d.id === activeDocId}
              className={d.id === activeDocId ? 'tab on' : 'tab'}
              onClick={() => setActiveDocId(d.id)}
            >
              {d.title}
            </button>
          ))}
        </div>
        <button onClick={saveBaseline}>保存为基准</button>
        <button onClick={() => setShowDiff(true)}>对照基准</button>
        <button className="outline-toggle" onClick={() => setOutlineOpen((o) => !o)}>
          {outlineOpen ? '收起提纲' : '展开提纲'}
        </button>
      </header>

      <div className={`layout${outlineOpen ? ' ol-open' : ''}`}>
        <aside className="col outline-col">
          <Outline
            doc={doc}
            isCollapsed={isCollapsed}
            selectedId={selectedId}
            affected={affected}
            onJump={jumpToHeading}
            onToggle={toggleCollapse}
            itemRefs={outlineRefs}
          />
          <Warnings
            warnings={warnings}
            resolved={resolved}
            textOf={(id) => flatHeadings.find((h) => h.id === id)?.text ?? id}
            onJump={jumpToHeading}
          />
        </aside>

        <main className="col body-col">
          <BodyView
            doc={doc}
            isCollapsed={isCollapsed}
            selectedId={selectedId}
            affected={affected}
            flashId={flashId}
            onSelect={setSelectedId}
            onToggle={toggleCollapse}
            onBack={backToOutline}
            headingRefs={headingRefs}
            collapseRefs={collapseRefs}
          />
        </main>

        <aside className="col insp-col">
          <Inspector heading={selected} affectedHeadings={affectedHeadings} onUpdate={updateHeading} onJump={jumpToHeading} />
          <LogPanel entries={log} docTitle={doc.title} onExport={exportLog} />
        </aside>
      </div>

      {showDiff && (
        <DiffPanel
          docTitle={doc.title}
          baseline={baseline}
          entries={baseline ? diffBaseline(baseline, doc) : null}
          onSave={saveBaseline}
          onInsertDup={insertDuplicate}
          onClose={() => setShowDiff(false)}
        />
      )}

      <footer className="foot">
        键盘：Tab 移动焦点 · 提纲中 ↑/↓ 切换条目 · Enter 跳到正文 · 正文标题上 Esc 返回提纲 · 窄窗口用顶部「展开提纲」按钮
      </footer>
    </div>
  );
}
