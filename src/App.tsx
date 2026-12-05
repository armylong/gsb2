import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DOCS } from './data/handouts';
import {
  blockLabel,
  computeNoteOrder,
  DEFAULT_SETTINGS,
  isBlock,
  PAPERS,
  type ContentBlock,
  type HandoutDoc,
  type LayoutSettings,
} from './model';
import type { Selection } from './components/Manuscript';
import { makeGeometry } from './layout/geometry';
import { paginate, type Metrics } from './layout/engine';
import { MeasureLayer } from './components/MeasureLayer';
import { PageGap, ProofPage } from './components/ProofPage';
import { Manuscript } from './components/Manuscript';
import { Toolbar } from './components/Toolbar';

function cloneDoc(d: HandoutDoc): HandoutDoc {
  return JSON.parse(JSON.stringify(d)) as HandoutDoc;
}

const firstBlockId = (doc: HandoutDoc): string =>
  doc.items.find(isBlock)?.id ?? '';

export default function App() {
  const [docId, setDocId] = useState(DOCS[0].id);
  const [work, setWork] = useState<HandoutDoc>(() => cloneDoc(DOCS[0]));
  const [past, setPast] = useState<HandoutDoc[]>([]);
  const [future, setFuture] = useState<HandoutDoc[]>([]);
  const [settings, setSettings] = useState<LayoutSettings>(DEFAULT_SETTINGS);
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [selection, setSelection] = useState<Selection>({
    kind: 'block',
    id: firstBlockId(DOCS[0]),
  });
  const [flashBlockId, setFlashBlockId] = useState<string | null>(null);

  const previewRef = useRef<HTMLDivElement>(null);
  const manuscriptScrollRef = useRef<HTMLDivElement>(null);
  const flashTimer = useRef<number>(0);
  const didFit = useRef(false);

  const zoom = settings.zoom;
  const g = useMemo(
    () => makeGeometry({ paper: settings.paper, marginMm: settings.marginMm, fontSize: settings.fontSize }),
    [settings.paper, settings.marginMm, settings.fontSize],
  );
  const noteOrder = useMemo(() => computeNoteOrder(work), [work]);
  const noteNumber = useMemo(() => {
    const m: Record<string, number> = {};
    noteOrder.forEach((id, i) => (m[id] = i + 1));
    return m;
  }, [noteOrder]);

  const layout = useMemo(
    () => (metrics ? paginate(work, metrics, g, noteOrder) : null),
    [metrics, work, g, noteOrder],
  );

  /* ---------------- 历史：撤销 / 重做（快照式） ---------------- */

  const commit = useCallback(
    (next: HandoutDoc) => {
      setPast((p) => [...p, work]);
      setFuture([]);
      setWork(next);
    },
    [work],
  );

  const undo = useCallback(() => {
    setPast((p) => {
      if (p.length === 0) return p;
      const prev = p[p.length - 1];
      setFuture((f) => [work, ...f]);
      setWork(prev);
      return p.slice(0, -1);
    });
  }, [work]);

  const redo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const next = f[0];
      setPast((p) => [...p, work]);
      setWork(next);
      return f.slice(1);
    });
  }, [work]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (key === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  /* ---------------- 文档切换 ---------------- */

  const changeDoc = (id: string) => {
    const d = DOCS.find((x) => x.id === id);
    if (!d) return;
    setDocId(id);
    setWork(cloneDoc(d));
    setPast([]);
    setFuture([]);
    setSelection({ kind: 'block', id: firstBlockId(d) });
    didFit.current = false;
  };

  const patchSettings = useCallback((patch: Partial<LayoutSettings>) => {
    setSettings((s) => ({ ...s, ...patch }));
  }, []);

  /* ---------------- 打印 @page 尺寸随纸张切换 ---------------- */

  useEffect(() => {
    let el = document.getElementById('print-page-style') as HTMLStyleElement | null;
    if (!el) {
      el = document.createElement('style');
      el.id = 'print-page-style';
      document.head.appendChild(el);
    }
    const p = PAPERS[settings.paper];
    el.textContent = `@page { size: ${p.wMm}mm ${p.hMm}mm; margin: 0; }`;
  }, [settings.paper]);

  const handlePrint = () => {
    // 确保最新排版已提交，然后走浏览器打印。
    requestAnimationFrame(() => window.print());
  };

  /* ---------------- 缩放（只改视觉）与适应 ---------------- */

  const fitZoom = useCallback(() => {
    const el = previewRef.current;
    if (!el) return;
    const availH = el.clientHeight - 40;
    const availW = el.clientWidth - 72;
    const z = Math.min(1.1, availH / g.paperH, availW / g.paperW);
    setSettings((s) => ({ ...s, zoom: Math.max(0.4, Math.round(z * 100) / 100) }));
  }, [g]);

  useEffect(() => {
    if (layout && !didFit.current) {
      didFit.current = true;
      const id = requestAnimationFrame(() => fitZoom());
      return () => cancelAnimationFrame(id);
    }
  }, [layout, fitZoom]);

  /* ---------------- 定位联动 ---------------- */

  const scrollManuscriptTo = useCallback((sel: Selection) => {
    const root = manuscriptScrollRef.current;
    if (!root) return;
    const selector =
      sel.kind === 'block'
        ? `[data-ms-block-id="${CSS.escape(sel.id)}"]`
        : `[data-ms-break-id="${CSS.escape(sel.id)}"]`;
    root.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const flashBlock = useCallback((id: string) => {
    setFlashBlockId(id);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashBlockId(null), 1700);
  }, []);

  const locateBlockFromPreview = useCallback(
    (id: string) => {
      setSelection({ kind: 'block', id });
      scrollManuscriptTo({ kind: 'block', id });
      flashBlock(id);
    },
    [scrollManuscriptTo, flashBlock],
  );

  const locateBreakFromPreview = useCallback(
    (id: string) => {
      setSelection({ kind: 'break', id });
      scrollManuscriptTo({ kind: 'break', id });
    },
    [scrollManuscriptTo],
  );

  const scrollPreviewToBlock = useCallback((id: string) => {
    const root = previewRef.current;
    if (!root) return;
    root
      .querySelector(`.sheet [data-block-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  /** 预览内激活（点击/键盘）：换页胶囊 / 脚注条目 / 脚注上标 / 正文片段 → 回到原稿对应处。 */
  const activateFromPreview = (target: HTMLElement) => {
    const gapBreak = target.closest<HTMLElement>('[data-gap-break]');
    if (gapBreak?.dataset.gapBreak) {
      locateBreakFromPreview(gapBreak.dataset.gapBreak);
      return;
    }
    const gapPage = target.closest<HTMLElement>('[data-gap-page]');
    if (gapPage?.dataset.gapPage != null && layout) {
      const idx = Number(gapPage.dataset.gapPage);
      const p = layout.pages[idx];
      if (p?.firstBlockId) locateBlockFromPreview(p.firstBlockId);
      return;
    }
    const fnEntry = target.closest<HTMLElement>('[data-fn-entry]');
    if (fnEntry?.dataset.blockId) {
      locateBlockFromPreview(fnEntry.dataset.blockId);
      return;
    }
    const cite = target.closest<HTMLElement>('[data-cite-instance]');
    if (cite) {
      const owner = cite.closest<HTMLElement>('[data-block-id]');
      if (owner?.dataset.blockId) locateBlockFromPreview(owner.dataset.blockId);
      return;
    }
    const blockEl = target.closest<HTMLElement>('[data-block-id]');
    if (blockEl?.dataset.blockId) {
      locateBlockFromPreview(blockEl.dataset.blockId);
    }
  };

  const onPreviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
    activateFromPreview(e.target as HTMLElement);
  };

  const onPreviewKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-fn-entry],[data-cite-instance],[data-gap-break],[data-gap-page]')) {
      e.preventDefault();
      activateFromPreview(target);
    }
  };

  /** 改字号/纸张/页边距/文档或撤销后，预览保持在刚刚选中的段落。 */
  const layoutSig = [
    docId,
    settings.paper,
    settings.marginMm,
    settings.fontSize,
    work.items.map((i) => i.id).join('|'),
    past.length,
    future.length,
  ].join('#');
  useEffect(() => {
    if (!layout || selection.kind !== 'block' || !selection.id) return;
    const root = previewRef.current;
    if (!root) return;
    root
      .querySelector(`.sheet [data-block-id="${CSS.escape(selection.id)}"]`)
      ?.scrollIntoView({ behavior: 'auto', block: 'center' });
    // 只在排版签名变化时跟随，选中项变化由各自点击处理滚动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutSig]);

  /* ---------------- 分页标记增删 ---------------- */

  const insertBreakAfter = (blockId: string) => {
    const idx = work.items.findIndex((i) => isBlock(i) && i.id === blockId);
    if (idx < 0) return;
    const marker = {
      id: `d-break-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'break' as const,
    };
    const items = [...work.items];
    items.splice(idx + 1, 0, marker);
    commit({ ...work, items });
    setSelection({ kind: 'break', id: marker.id });
  };

  const deleteBreak = (markerId: string) => {
    const items = work.items.filter((i) => !(i.type === 'break' && i.id === markerId));
    commit({ ...work, items });
    if (selection.kind === 'break' && selection.id === markerId) {
      const first = items.find(isBlock);
      setSelection(first ? { kind: 'block', id: first.id } : { kind: 'block', id: '' });
    }
  };

  /* ---------------- 调试钩子（供端到端校验读取排版结果） ---------------- */

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__proof = {
      layout,
      work,
      settings,
      metrics,
      docId,
    };
  }, [layout, work, settings, metrics, docId]);

  const selectedBlock: ContentBlock | undefined =
    selection.kind === 'block'
      ? (work.items.find((i) => isBlock(i) && i.id === selection.id) as ContentBlock | undefined)
      : undefined;
  const selLabel =
    selection.kind === 'break'
      ? '手动分页标记'
      : selectedBlock
        ? selectedBlock.type === 'example'
          ? (selectedBlock.example?.title ?? '例题')
          : (() => {
              const firstText = selectedBlock.inlines?.find((n) => n.kind === 'text');
              const snippet =
                firstText && firstText.kind === 'text'
                  ? firstText.text.replace(/\s+/g, '').slice(0, 14)
                  : '';
              return `${blockLabel(selectedBlock)}${snippet ? ` · ${snippet}…` : ''}`;
            })()
        : '（未选择）';

  return (
    <div className="app">
      <Toolbar
        docs={DOCS}
        docId={docId}
        onDocChange={changeDoc}
        settings={settings}
        onSettingsChange={patchSettings}
        onUndo={undo}
        onRedo={redo}
        canUndo={past.length > 0}
        canRedo={future.length > 0}
        onPrint={handlePrint}
        onFitZoom={fitZoom}
        pageCount={layout?.pages.length ?? null}
      />

      <div className="workspace">
        <Manuscript
          doc={work}
          noteNumber={noteNumber}
          selection={selection}
          scrollRef={manuscriptScrollRef}
          onSelectBlock={(id) => {
            setSelection({ kind: 'block', id });
            scrollPreviewToBlock(id);
          }}
          onSelectBreak={(id) => setSelection({ kind: 'break', id })}
          onInsertBreakAfter={insertBreakAfter}
          onDeleteBreak={deleteBreak}
        />

        <section className="preview-column">
          <div
            className="preview-pane"
            ref={previewRef}
            onClick={onPreviewClick}
            onKeyDown={onPreviewKeyDown}
          >
            <MeasureLayer doc={work} geometry={g} noteNumber={noteNumber} onMetrics={setMetrics} />

            {!layout || !metrics ? (
              <div className="loading-card">
                <div className="loading-spinner" />
                正在用真实换行测量并分页…
              </div>
            ) : (
              <div className="zoom-sizer" style={{ width: g.paperW * zoom }}>
                {layout.pages.map((p, i) => (
                  <Fragment key={p.index}>
                    <div className="zoom-unit" style={{ width: g.paperW * zoom, height: g.paperH * zoom }}>
                      <div className="zoom-inner" style={{ zoom }}>
                        <ProofPage
                          page={p}
                          doc={work}
                          metrics={metrics}
                          layout={layout}
                          flashBlockId={flashBlockId}
                        />
                      </div>
                    </div>
                    {i < layout.pages.length - 1 && (
                      <div className="gap-row" style={{ height: 46 }}>
                        <PageGap page={p} nextPageIndex={i + 1} totalPages={layout.pages.length} />
                      </div>
                    )}
                  </Fragment>
                ))}
              </div>
            )}
          </div>

          <div className="status-bar no-print">
            <span className="status-item">
              {layout ? `校样 ${layout.pages.length} 页` : '排版中…'} · {PAPERS[settings.paper].name} · 边距 {settings.marginMm}mm · 正文 {settings.fontSize}px
            </span>
            <span className="status-item status-sel">当前定位：{selLabel}</span>
            <span className="status-item status-tip">
              讲义一试试字号 16↔17：临界页的脚注会跨页重算
            </span>
            <span className="status-item status-print">打印时选边距「无」、缩放 100%</span>
          </div>
        </section>
      </div>
    </div>
  );
}
