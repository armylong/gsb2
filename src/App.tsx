import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from './store';
import { collectLinks, isBroken, locatePara } from './links';
import { Sidebar } from './components/Sidebar';
import { DocView } from './components/DocView';
import { LinkPanel } from './components/LinkPanel';
import { AffectedDialog, type DialogReq } from './components/AffectedDialog';
import { scrollToPara } from './dom';
import type { Doc } from './types';

export function App() {
  const { state, dispatch } = useStore();
  const { docs, ui, past, future } = state;
  const [dialog, setDialog] = useState<DialogReq | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const allLinks = useMemo(() => collectLinks(docs), [docs]);
  const linksByPara = useMemo(() => {
    const m = new Map<string, typeof allLinks>();
    for (const l of allLinks) {
      const k = `${l.docId}/${l.paraId}`;
      m.set(k, [...(m.get(k) ?? []), l]);
    }
    return m;
  }, [allLinks]);
  const brokenCount = allLinks.filter((l) => isBroken(l.status)).length;

  // 刷新后恢复上次打开的位置
  useEffect(() => {
    if (ui.selected) scrollToPara(ui.selected.docId, ui.selected.paraId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const moveSelection = useCallback(
    (dir: 1 | -1) => {
      const doc = docs.find((d) => d.id === ui.activeDocId);
      if (!doc) return;
      const flat = doc.chapters.flatMap((c) => c.paras);
      if (flat.length === 0) return;
      const idx = flat.findIndex((p) => p.id === ui.selected?.paraId);
      const next = flat[(idx + dir + flat.length) % flat.length] ?? flat[0];
      dispatch({ type: 'select', docId: doc.id, paraId: next.id });
      scrollToPara(doc.id, next.id);
    },
    [docs, ui.activeDocId, ui.selected, dispatch],
  );

  const switchDoc = useCallback(
    (dir: 1 | -1) => {
      const open = ui.openDocIds;
      if (open.length === 0) return;
      const idx = open.indexOf(ui.activeDocId ?? '');
      const next = open[(idx + dir + open.length) % open.length];
      dispatch({ type: 'setActiveDoc', docId: next });
    },
    [ui.openDocIds, ui.activeDocId, dispatch],
  );

  const nextBroken = useCallback(() => {
    const broken = allLinks.filter((l) => isBroken(l.status));
    if (broken.length === 0) return;
    const curKey = ui.selected ? `${ui.selected.docId}/${ui.selected.paraId}` : '';
    const after = broken.find((l) => `${l.docId}/${l.paraId}` > curKey) ?? broken[0];
    dispatch({ type: 'select', docId: after.docId, paraId: after.paraId });
    scrollToPara(after.docId, after.paraId);
  }, [allLinks, ui.selected, dispatch]);

  const followFirstLink = useCallback(() => {
    if (!ui.selected) return;
    const occs = allLinks.filter(
      (l) => l.docId === ui.selected!.docId && l.paraId === ui.selected!.paraId,
    );
    const target = occs.find((l) => l.status.kind === 'ok') ?? occs[0];
    if (!target || target.status.kind !== 'ok') return;
    const s = target.status;
    const tDoc = docs.find((d) => d.id === s.docId);
    const ch = tDoc?.chapters.find((c) => c.id === s.chapterId);
    const paraId = s.paraId ?? ch?.paras[0]?.id;
    if (!paraId) return;
    dispatch({ type: 'select', docId: s.docId, paraId });
    scrollToPara(s.docId, paraId);
  }, [allLinks, ui.selected, docs, dispatch]);

  const openRename = useCallback(() => {
    if (!ui.selected) return;
    const doc = docs.find((d) => d.id === ui.selected!.docId);
    const loc = doc ? locatePara(doc, ui.selected!.paraId) : undefined;
    if (doc && loc) setDialog({ kind: 'rename', docId: doc.id, chapterId: loc.chapter.id });
  }, [docs, ui.selected]);

  const openMove = useCallback(() => {
    if (ui.selected) setDialog({ kind: 'move', docId: ui.selected.docId, paraId: ui.selected.paraId });
  }, [ui.selected]);

  const doExport = useCallback(() => {
    const payload = { version: 1, exportedAt: new Date().toISOString(), docs };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'docs-export.json';
    a.click();
    URL.revokeObjectURL(a.href);
  }, [docs]);

  const doImport = useCallback(
    async (file: File) => {
      try {
        const parsed = JSON.parse(await file.text());
        const list: Doc[] = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.docs)
            ? parsed.docs
            : parsed?.id
              ? [parsed]
              : [];
        const valid = list.filter(
          (d) => d && typeof d.id === 'string' && Array.isArray(d.chapters),
        );
        if (valid.length === 0) {
          alert('文件里没有可识别的文档(需要 {docs:[...]} 或单个文档)。');
          return;
        }
        dispatch({ type: 'addDocs', docs: valid, activate: valid[0].id });
      } catch {
        alert('导入失败:不是有效的 JSON 文件。');
      }
    },
    [dispatch],
  );

  // 键盘走完整流程:导航 j/k、切换文档 [ ]、跟随引用 Enter、下一个失效 n、
  // 改标题 r、移动段落 m、撤销 u / 重做 U、导入 i、导出 e、帮助 ?
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
        return;
      }
      if (typing) return;
      if (e.key === 'Escape') {
        setDialog(null);
        setShowHelp(false);
        return;
      }
      if (dialog) return; // 对话框打开时用原生 Tab/空格/回车
      switch (e.key) {
        case 'j':
        case 'ArrowDown':
          e.preventDefault();
          moveSelection(1);
          break;
        case 'k':
        case 'ArrowUp':
          e.preventDefault();
          moveSelection(-1);
          break;
        case '[':
          switchDoc(-1);
          break;
        case ']':
          switchDoc(1);
          break;
        case 'Enter':
          followFirstLink();
          break;
        case 'n':
          nextBroken();
          break;
        case 'r':
          openRename();
          break;
        case 'm':
          openMove();
          break;
        case 'u':
          dispatch({ type: 'undo' });
          break;
        case 'U':
          dispatch({ type: 'redo' });
          break;
        case 'e':
          doExport();
          break;
        case 'i':
          fileRef.current?.click();
          break;
        case '?':
          setShowHelp((v) => !v);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog, moveSelection, switchDoc, followFirstLink, nextBroken, openRename, openMove, doExport, dispatch]);

  return (
    <div className="app">
      <header className="toolbar">
        <strong>文档链接核对</strong>
        <button onClick={() => dispatch({ type: 'undo' })} disabled={past.length === 0} title="u / Ctrl+Z">
          ↩ 撤销{past.length > 0 ? `:${past[past.length - 1].label}` : ''}
        </button>
        <button onClick={() => dispatch({ type: 'redo' })} disabled={future.length === 0} title="U / Ctrl+Shift+Z">
          ↪ 重做{future.length > 0 ? `:${future[future.length - 1].label}` : ''}
        </button>
        <span className="sep" />
        <button onClick={openRename} disabled={!ui.selected} title="r">
          改标题(r)
        </button>
        <button onClick={openMove} disabled={!ui.selected} title="m">
          移动段落(m)
        </button>
        <button onClick={nextBroken} disabled={brokenCount === 0} title="n">
          下一个失效(n) <span className="badge st-doc-missing">{brokenCount}</span>
        </button>
        <span className="sep" />
        <button onClick={() => fileRef.current?.click()} title="i">
          导入(i)
        </button>
        <button onClick={doExport} title="e">
          导出(e)
        </button>
        <button onClick={() => dispatch({ type: 'reset' })}>重置示例</button>
        <button onClick={() => setShowHelp((v) => !v)} title="?">
          快捷键(?)
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) doImport(f);
            e.target.value = '';
          }}
        />
      </header>

      <div className="main">
        <Sidebar />
        <DocView linksByPara={linksByPara} />
        <LinkPanel allLinks={allLinks} />
      </div>

      <footer className="statusbar">
        {docs.length} 个文档 · {allLinks.length} 条链接 · {brokenCount} 条失效 ·
        撤销栈 {past.length} / 重做栈 {future.length} · 草稿已自动保存,刷新后恢复
      </footer>

      {dialog && <AffectedDialog key={JSON.stringify(dialog)} req={dialog} onClose={() => setDialog(null)} />}

      {showHelp && (
        <div className="dialog-backdrop" onClick={() => setShowHelp(false)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h3>键盘操作</h3>
            <table className="keys">
              <tbody>
                <tr><td><kbd>j</kbd>/<kbd>k</kbd> 或 <kbd>↑</kbd>/<kbd>↓</kbd></td><td>上/下一段</td></tr>
                <tr><td><kbd>[</kbd> / <kbd>]</kbd></td><td>切换打开的文档</td></tr>
                <tr><td><kbd>Enter</kbd></td><td>跟随当前段第一条有效引用</td></tr>
                <tr><td><kbd>n</kbd></td><td>跳到下一个失效引用</td></tr>
                <tr><td><kbd>r</kbd></td><td>改当前章标题(先列受影响链接)</td></tr>
                <tr><td><kbd>m</kbd></td><td>把当前段移入另一章(正文与内部引用一起走)</td></tr>
                <tr><td><kbd>u</kbd> / <kbd>U</kbd></td><td>撤销 / 重做(一次批改变更算一组)</td></tr>
                <tr><td><kbd>i</kbd> / <kbd>e</kbd></td><td>导入 / 导出 JSON</td></tr>
                <tr><td><kbd>Esc</kbd></td><td>关闭对话框</td></tr>
              </tbody>
            </table>
            <p className="hint">
              链接写法:[[docId/章号]]、[[docId/章号#段落id]]、[[标题]]、都可加 |显示文本。
              重名标题请用「文档 + 章号」形式区分。
            </p>
            <DialogClose onClose={() => setShowHelp(false)} />
          </div>
        </div>
      )}
    </div>
  );
}

function DialogClose({ onClose }: { onClose: () => void }) {
  return (
    <div className="dialog-btns">
      <button className="primary" onClick={onClose} autoFocus>
        关闭(Esc)
      </button>
    </div>
  );
}
