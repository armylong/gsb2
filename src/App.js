import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useMemo, useRef, useState } from 'react';
import { PRESETS, htmlForDoc, makePara, markStates, mergeParas, plainText, reaffirmMark, removeMark, repinMark, replaceText, resolveDirection, selectionPieces, splitPara, } from './model';
import { ParaEditor } from './components/ParaEditor';
import { PreviewPane } from './components/PreviewPane';
import './styles.css';
let seq = 0;
export default function App() {
    const [doc, setDoc] = useState(() => PRESETS[0].build());
    const [presetKey, setPresetKey] = useState(PRESETS[0].key);
    const [activeId, setActiveId] = useState(null);
    const [sel, setSel] = useState(null);
    const [jump, setJump] = useState(null);
    const [notices, setNotices] = useState([]);
    const [log, setLog] = useState([]);
    const [measures, setMeasures] = useState({ narrow: {}, wide: {} });
    const [narrowW, setNarrowW] = useState(360);
    const [wideW, setWideW] = useState(560);
    const [pasteBox, setPasteBox] = useState('');
    const [expected, setExpected] = useState(null);
    const [lastCopy, setLastCopy] = useState('');
    const [showHtml, setShowHtml] = useState(false);
    const editors = useRef(new Map());
    const jumpKey = useRef(0);
    const noticeTimers = useRef([]);
    useEffect(() => () => noticeTimers.current.forEach((t) => clearTimeout(t)), []);
    const notify = (text, kind = 'ok') => {
        const n = { id: ++seq, text, kind };
        setNotices((prev) => [...prev.slice(-3), n]);
        const t = window.setTimeout(() => {
            setNotices((prev) => prev.filter((x) => x.id !== n.id));
        }, 4600);
        noticeTimers.current.push(t);
    };
    const pushLog = (op, note, before, after) => {
        setLog((prev) => [{ id: ++seq, op, note, before, after }, ...prev].slice(0, 14));
    };
    const activePara = doc.paras.find((p) => p.id === activeId) ?? null;
    const selPara = sel ? doc.paras.find((p) => p.id === sel.paraId) ?? null : null;
    const updatePara = (paraId, fn) => {
        setDoc((d) => ({ ...d, paras: d.paras.map((p) => (p.id === paraId ? fn(p) : p)) }));
    };
    const editorRef = (paraId, el) => {
        if (el)
            editors.current.set(paraId, el);
        else
            editors.current.delete(paraId);
    };
    const onMeasure = (pane) => (m) => {
        setMeasures((prev) => {
            const old = prev[pane][m.paraId];
            if (old &&
                old.totalLines === m.totalLines &&
                old.caret?.line === m.caret?.line &&
                old.pieces.length === m.pieces.length &&
                old.pieces.every((p, i) => {
                    const q = m.pieces[i];
                    return p.start === q.start && p.end === q.end && p.screenRank === q.screenRank && p.rects.length === q.rects.length;
                })) {
                return prev;
            }
            return { ...prev, [pane]: { ...prev[pane], [m.paraId]: m } };
        });
    };
    /* ------------------------ text edits ------------------------ */
    const onChangeText = (paraId, value) => {
        updatePara(paraId, (p) => replaceText(p, value));
    };
    const onDirection = (paraId, direction) => {
        const p = doc.paras.find((x) => x.id === paraId);
        if (!p)
            return;
        const before = resolveDirection(p).dir;
        updatePara(paraId, (cur) => ({ ...cur, direction }));
        const after = resolveDirection({ ...p, direction }).dir;
        pushLog('方向切换', `段 ${doc.paras.indexOf(p) + 1}：${direction}`, `${before}`, `${after}`);
        notify(`${before === after ? '显示方向不变' : `显示方向 ${before} → ${after}`}；两侧预览同步`);
    };
    const onMarkSelection = (paraId, from, to) => {
        const p = doc.paras.find((x) => x.id === paraId);
        if (!p)
            return;
        if (from === to) {
            notify('先在编辑区选中编号一类的文字，再点“标记选中为固定块”', 'warn');
            return;
        }
        const lo = Math.min(from, to);
        const hi = Math.max(from, to);
        const text = p.text.slice(lo, hi);
        if (!text.trim()) {
            notify('不能把空白标成固定块', 'warn');
            return;
        }
        const clash = p.marks.find((m) => lo < m.end && hi > m.start);
        if (clash) {
            notify(`选区 ${lo}–${hi} 与已有的固定块 ${JSON.stringify(clash.asserted)}（${clash.start}–${clash.end}）重叠；` +
                '已拒绝创建。先去掉或修正那个固定块再来。', 'warn');
            return;
        }
        updatePara(paraId, (cur) => ({
            ...cur,
            marks: [...cur.marks, { id: 'm_' + Math.random().toString(36).slice(2, 8), start: lo, end: hi, asserted: text }],
        }));
        pushLog('标记固定块', `${lo}–${hi}`, text, 'LTR 隔离');
        notify(`已把 ${JSON.stringify(text)} 标记为始终从左读的固定块`);
    };
    const onReaffirm = (paraId, markId) => {
        updatePara(paraId, (p) => reaffirmMark(p, markId));
        notify('已采用当前范围：这个固定块以现在圈住的字为准');
    };
    const onRepin = (paraId, markId, from, to) => {
        const p = doc.paras.find((x) => x.id === paraId);
        if (!p)
            return;
        if (to <= from) {
            updatePara(paraId, (cur) => removeMark(cur, markId));
            notify('修正范围为空，这个固定块已删除', 'warn');
            return;
        }
        updatePara(paraId, (cur) => repinMark(cur, markId, from, to));
        notify(`固定块已重新钉到 ${from}–${to}：${JSON.stringify(p.text.slice(from, to))}`);
    };
    const onRemoveMark = (paraId, markId) => {
        updatePara(paraId, (p) => removeMark(p, markId));
        notify('已去掉这个固定块，文字回到普通段落内容', 'warn');
    };
    /* ------------------------ structural ------------------------ */
    const onSplitAt = (paraId, at) => {
        const p = doc.paras.find((x) => x.id === paraId);
        if (!p)
            return;
        const crossing = p.marks.filter((m) => m.start < at && m.end > at);
        const idx = doc.paras.indexOf(p);
        setDoc((d) => {
            const list = d.paras.slice();
            const target = list.findIndex((x) => x.id === paraId);
            const [left, right] = splitPara(list[target], at);
            list.splice(target, 1, left, right);
            return { ...d, paras: list };
        });
        setSel(null);
        if (crossing.length) {
            notify(`拆在 ${at}：固定块 ${crossing.map((m) => JSON.stringify(m.asserted)).join('、')} 正好跨在切口上，两半各留标记并标为“拆分截断”，可在标记卡片里原地修正。`, 'warn');
        }
        else {
            notify(`已拆成段 ${idx + 1} / ${idx + 2} 两段；${p.marks.length} 个标记随文字留在各自一侧`);
        }
        pushLog('拆段', `段 ${idx + 1} @ ${at}`, JSON.stringify(p.text), '→ 两段');
    };
    const onMergeDown = (paraId) => {
        const i = doc.paras.findIndex((p) => p.id === paraId);
        if (i < 0 || i >= doc.paras.length - 1) {
            notify('没有下一段可并入', 'warn');
            return;
        }
        const merged = mergeParas(doc.paras[i], doc.paras[i + 1]);
        setDoc((d) => {
            const list = d.paras.slice();
            const at = list.findIndex((p) => p.id === paraId);
            list.splice(at, 2, mergeParas(list[at], list[at + 1]));
            return { ...d, paras: list };
        });
        setActiveId(merged.id);
        setSel(null);
        notify(`段 ${i + 1} + 段 ${i + 2} 已合并（中间留一个换行）；${merged.marks.length} 个固定块按新位置整体平移，仍指向原来的字`);
        pushLog('合段', `段 ${i + 1} + ${i + 2}`, JSON.stringify(doc.paras[i].text), JSON.stringify(merged.text));
    };
    const onDeletePara = (paraId) => {
        const i = doc.paras.findIndex((p) => p.id === paraId);
        if (i < 0)
            return;
        setDoc((d) => {
            let list = d.paras.filter((x) => x.id !== paraId);
            if (list.length === 0)
                list = [makePara('', 'auto', [], '新段')];
            return { ...d, paras: list };
        });
        if (activeId === paraId)
            setActiveId(null);
        if (sel?.paraId === paraId)
            setSel(null);
        notify(`已删除段 ${i + 1}，其中 ${doc.paras[i].marks.length} 个固定块一并移除`, 'warn');
    };
    const addPara = (afterId) => {
        const p = makePara('', 'auto', [], '新段');
        setDoc((d) => {
            if (!afterId)
                return { ...d, paras: [...d.paras, p] };
            const i = d.paras.findIndex((x) => x.id === afterId);
            const list = d.paras.slice();
            list.splice(i + 1, 0, p);
            return { ...d, paras: list };
        });
        setActiveId(p.id);
        setSel(null);
        requestAnimationFrame(() => editors.current.get(p.id)?.focus());
    };
    const loadPreset = (key) => {
        const preset = PRESETS.find((x) => x.key === key);
        if (!preset)
            return;
        setPresetKey(key);
        setDoc(preset.build());
        setSel(null);
        setActiveId(null);
        setMeasures({ narrow: {}, wide: {} });
        setLog([]);
        setPasteBox('');
        setExpected(null);
        setShowHtml(false);
        notify(`已载入「${preset.label}」`);
    };
    /* ------------------------ selection ------------------------ */
    const pickPreview = (paraId, anchor, focus, focusInput) => {
        setSel({ paraId, anchor, focus });
        setActiveId(paraId);
        if (focusInput) {
            jumpKey.current += 1;
            setJump({
                paraId,
                from: Math.min(anchor, focus),
                to: Math.max(anchor, focus),
                key: jumpKey.current,
            });
        }
    };
    const pickChunk = (paraId, start, end) => {
        setSel({ paraId, anchor: start, focus: end });
        setActiveId(paraId);
        jumpKey.current += 1;
        setJump({ paraId, from: start, to: end, key: jumpKey.current });
        const p = doc.paras.find((x) => x.id === paraId);
        if (p) {
            notify(`点选片段 ${JSON.stringify(p.text.slice(start, end))} @ ${start}–${end}，已回到编辑区对应文字`);
        }
    };
    /* ------------------------ copy ------------------------ */
    const copyText = async (text, label) => {
        const trimmed = text;
        try {
            await navigator.clipboard.writeText(trimmed);
            setLastCopy(trimmed);
            notify(`已复制${label}（${trimmed.length} 字符）`);
            return true;
        }
        catch {
            setLastCopy(trimmed);
            notify(`浏览器拒绝写剪贴板：已在下方“手动复制”框里给出同样的 ${trimmed.length} 字符`, 'warn');
            return false;
        }
    };
    const copyAll = () => {
        const t = plainText(doc.paras);
        setExpected(t);
        void copyText(t, '普通文本全文');
    };
    const copySelection = () => {
        if (!selPara || !sel) {
            notify('先在预览里拖选或点选一段', 'warn');
            return;
        }
        const a = Math.min(sel.anchor, sel.focus);
        const b = Math.max(sel.anchor, sel.focus);
        if (a === b) {
            notify('当前只有插入点，没有可复制的选区', 'warn');
            return;
        }
        const t = selPara.text.slice(a, b);
        setExpected(t);
        void copyText(t, `选区（${a}–${b}）`);
    };
    const copyHtml = () => {
        const html = htmlForDoc(doc.paras);
        setShowHtml(true);
        void copyText(html, '带阅读方向的 HTML');
    };
    /* ------------------------ derived ------------------------ */
    const selPieces = useMemo(() => {
        if (!selPara || !sel)
            return [];
        const a = Math.min(sel.anchor, sel.focus);
        const b = Math.max(sel.anchor, sel.focus);
        if (a === b)
            return [];
        return selectionPieces(selPara, a, b);
    }, [selPara, sel]);
    const pasteOk = expected != null && pasteBox !== '' ? pasteBox === expected : null;
    return (_jsxs("div", { className: "app", children: [_jsxs("header", { className: "topbar", children: [_jsxs("div", { className: "brand", children: [_jsx("span", { className: "logo", children: "\u21C4" }), _jsxs("div", { children: [_jsx("div", { className: "brand-title", children: "\u53CC\u5411\u7559\u8A00\u8F93\u5165\u8BD5\u9A8C\u53F0" }), _jsx("div", { className: "brand-sub", children: "\u82F1\u6587\u4E0E\u963F\u62C9\u4F2F\u8BED\u6DF7\u6392 \u00B7 \u7F16\u53F7 / \u62EC\u53F7 / \u7A7A\u6BB5 \u00B7 \u53EA\u770B\u6392\u7248\uFF0C\u4E0D\u505A\u7FFB\u8BD1" })] })] }), _jsxs("div", { className: "presets", children: [PRESETS.map((p) => (_jsx("button", { className: `preset ${presetKey === p.key ? 'on' : ''}`, onClick: () => loadPreset(p.key), title: p.hint, children: p.label }, p.key))), _jsx("button", { className: "preset", onClick: () => loadPreset(presetKey), title: "\u91CD\u65B0\u8F7D\u5165\u5F53\u524D\u793A\u4F8B\uFF0C\u4E22\u6389\u6240\u6709\u6539\u52A8", children: "\u91CD\u7F6E\u793A\u4F8B" })] })] }), _jsxs("section", { className: "hintbar", children: [_jsx("span", { children: "\u2460 \u7559\u8A00\u6309\u6BB5\u8F93\u5165\uFF0C\u6BCF\u6BB5\u53EF\u9009\u65B9\u5411" }), _jsx("span", { children: "\u2461 \u4E24\u680F\u4E0D\u540C\u680F\u5BBD\uFF0C\u6539\u65B9\u5411\u4E24\u8FB9\u540C\u6B65" }), _jsx("span", { children: "\u2462 \u9884\u89C8\u91CC\u70B9\u7247\u6BB5 \u2192 \u56DE\u5230\u8F93\u5165\u91CC\u7684\u8D77\u6B62" }), _jsx("span", { children: "\u2463 \u62C6\u6BB5 / \u5408\u6BB5\u4FDD\u7559\u7F16\u53F7\u6807\u8BB0" }), _jsx("span", { children: "\u2464 \u590D\u5236\u666E\u901A\u6587\u672C + \u5E26\u65B9\u5411 HTML" }), _jsx("span", { children: "\u2465 \u624B\u673A\u65AD\u884C / \u5F00\u5934\u7FFB\u8F6C\u7684\u9A8C\u6536\u793A\u4F8B" })] }), _jsxs("main", { className: "columns", children: [_jsxs("section", { className: "editor-col", children: [_jsxs("div", { className: "col-head", children: [_jsx("h2", { children: "\u5F55\u5165" }), _jsxs("span", { className: "col-sub", children: [doc.paras.length, " \u6BB5 \u00B7 \u5149\u6807\u4E0E\u9009\u533A\u6309\u5F55\u5165\u6B21\u5E8F\uFF08\u903B\u8F91\u4F4D\u7F6E\uFF09"] }), _jsx("button", { className: "mini on", onClick: () => addPara(), children: "+ \u52A0\u4E00\u6BB5" })] }), doc.paras.map((p, i) => (_jsx(ParaEditor, { para: p, index: i, active: activeId === p.id, jump: jump && jump.paraId === p.id ? jump : null, editorRef: editorRef, onChangeText: onChangeText, onDirection: onDirection, onMarkSelection: onMarkSelection, onRemoveMark: onRemoveMark, onReaffirmMark: onReaffirm, onRepinMark: onRepin, onSplitAt: onSplitAt, onMergeDown: onMergeDown, onDeletePara: onDeletePara, onFocusPara: setActiveId, onSelectionChange: (paraId, from, to) => {
                                    setActiveId(paraId);
                                    setSel({ paraId, anchor: from, focus: to });
                                }, onNotice: notify }, p.id))), _jsx("div", { className: "editor-foot", children: _jsx("button", { className: "preset", onClick: () => addPara(doc.paras[doc.paras.length - 1]?.id), children: "\u5728\u672B\u5C3E\u52A0\u6BB5" }) })] }), _jsxs("section", { className: "preview-col", children: [_jsxs("div", { className: "col-head", children: [_jsx("h2", { children: "\u9884\u89C8" }), _jsx("span", { className: "col-sub", children: "\u70B9\u4E00\u4E2A\u7247\u6BB5\u56DE\u5230\u8F93\u5165\uFF1B\u62D6\u9009\u8DE8\u65B9\u5411\u6587\u5B57\u4F1A\u6309\u5C4F\u5E55\u5206\u5757\u9AD8\u4EAE" })] }), _jsxs("div", { className: "width-controls", children: [_jsxs("label", { children: ["\u7A84\u680F ", _jsxs("b", { children: [narrowW, "px"] }), _jsx("input", { type: "range", min: 220, max: 420, value: narrowW, onChange: (e) => setNarrowW(Number(e.target.value)) })] }), _jsxs("label", { children: ["\u5BBD\u680F ", _jsxs("b", { children: [wideW, "px"] }), _jsx("input", { type: "range", min: 380, max: 760, value: wideW, onChange: (e) => setWideW(Number(e.target.value)) })] })] }), _jsxs("div", { className: "panes", children: [_jsx(PreviewPane, { paneId: "narrow", width: narrowW, paras: doc.paras, sel: sel, activeId: activeId, onSelect: pickPreview, onPickChunk: pickChunk, onMeasure: onMeasure('narrow') }), _jsx(PreviewPane, { paneId: "wide", width: wideW, paras: doc.paras, sel: sel, activeId: activeId, onSelect: pickPreview, onPickChunk: pickChunk, onMeasure: onMeasure('wide') })] }), _jsxs("div", { className: "inspect", children: [_jsx("div", { className: "inspect-head", children: "\u9009\u533A\u5728\u5C4F\u5E55\u4E0A\u7684\u5206\u5757" }), !selPara || !sel ? (_jsx("div", { className: "inspect-empty", children: "\u8FD8\u6CA1\u6709\u9009\u533A\uFF1A\u5728\u4EFB\u4E00\u9884\u89C8\u91CC\u62D6\u9009\u4E00\u6BB5\u6587\u5B57\uFF0C\u8FD9\u91CC\u4F1A\u5217\u51FA\u5C4F\u5E55\u4E0A\u5206\u5F00\u7684\u51E0\u5757\u3002" })) : Math.min(sel.anchor, sel.focus) === Math.max(sel.anchor, sel.focus) ? (_jsxs("div", { className: "inspect-empty", children: ["\u5F53\u524D\u662F\u63D2\u5165\u70B9 ", sel.anchor, "\uFF08\u6BB5 ", doc.paras.indexOf(selPara) + 1, "\uFF09\u3002\u62D6\u9009\u540E\u8FD9\u91CC\u4F1A\u5217\u51FA\u5206\u5757\u3002"] })) : (_jsx(SelectionInspector, { para: selPara, from: Math.min(sel.anchor, sel.focus), to: Math.max(sel.anchor, sel.focus), narrow: measures.narrow[selPara.id], wide: measures.wide[selPara.id], pieces: selPieces }))] }), _jsx(CaretPanel, { active: activePara, index: activePara ? doc.paras.indexOf(activePara) + 1 : null, narrow: activePara ? measures.narrow[activePara.id] : undefined, wide: activePara ? measures.wide[activePara.id] : undefined, sel: sel && selPara && activePara && selPara.id === activePara.id ? sel : null })] })] }), _jsxs("section", { className: "output-col", children: [_jsxs("div", { className: "out-card", children: [_jsxs("div", { className: "out-head", children: [_jsx("h3", { children: "\u590D\u5236\u666E\u901A\u6587\u672C" }), _jsx("span", { className: "out-sub", children: "\u53EA\u6709\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u62EC\u53F7\u3001\u6362\u884C\uFF1B\u4E0D\u5E26\u6807\u8BB0\u4E0E\u65B9\u5411" })] }), _jsxs("div", { className: "out-actions", children: [_jsx("button", { className: "mini on", onClick: copyAll, children: "\u590D\u5236\u5168\u6587" }), _jsx("button", { className: "mini", onClick: copySelection, children: "\u590D\u5236\u5F53\u524D\u9009\u533A" })] }), _jsx("textarea", { className: "out-text", readOnly: true, value: plainText(doc.paras), spellCheck: false }), _jsx("div", { className: "out-note", children: "\u7A7A\u6BB5\u4F1A\u4FDD\u7559\u6210\u4E00\u4E2A\u6362\u884C\uFF1B\u9009\u533A\u590D\u5236\u6309\u5F55\u5165\u6B21\u5E8F\u53D6\u5B57\uFF0C\u4E0D\u591A\u5E26\u524D\u540E\u5B57\u7B26\u3002" })] }), _jsxs("div", { className: "out-card", children: [_jsxs("div", { className: "out-head", children: [_jsx("h3", { children: "\u7C98\u8D34\u6838\u5BF9" }), _jsx("span", { className: "out-sub", children: "\u628A\u521A\u590D\u5236\u7684\u6587\u672C\u8D34\u8FDB\u4E0B\u9762\u8FD9\u4E2A\u7B80\u5355\u8F93\u5165\u6846" })] }), _jsx("textarea", { className: "paste-box", value: pasteBox, onChange: (e) => setPasteBox(e.target.value), placeholder: "\u5728\u8FD9\u91CC Ctrl/Cmd+V \u7C98\u8D34\u2026", spellCheck: false, dir: "auto" }), expected != null && (_jsxs("div", { className: `paste-check ${pasteOk ? 'ok' : pasteOk === false ? 'bad' : 'idle'}`, children: [pasteOk === true && _jsxs(_Fragment, { children: ["\u987A\u5E8F\u4E00\u81F4\uFF1A\u7C98\u8D34\u5185\u5BB9\u4E0E\u590D\u5236\u5185\u5BB9\u9010\u5B57\u7B26\u76F8\u540C\uFF08", expected.length, " \u5B57\u7B26\uFF09"] }), pasteOk === false && (_jsxs(_Fragment, { children: ["\u4E0E\u590D\u5236\u5185\u5BB9\u4E0D\u4E00\u81F4\uFF1A\u7C98\u8D34 ", pasteBox.length, " \u5B57\u7B26 / \u5E94\u4E3A ", expected.length, " \u5B57\u7B26\u3002", _jsxs("div", { className: "paste-diff", children: [_jsxs("span", { children: ["\u671F\u671B\uFF1A", JSON.stringify(expected.slice(0, 120))] }), _jsxs("span", { children: ["\u5B9E\u9645\uFF1A", JSON.stringify(pasteBox.slice(0, 120))] })] })] })), pasteOk === null && _jsxs(_Fragment, { children: ["\u5DF2\u628A\u671F\u671B\u5185\u5BB9\u8BB0\u4E0B\uFF08", expected.length, " \u5B57\u7B26\uFF09\uFF0C\u7C98\u8D34\u540E\u8FD9\u91CC\u4F1A\u9010\u5B57\u7B26\u6BD4\u5BF9\u3002"] })] })), lastCopy && (_jsxs("div", { className: "manual-copy", children: [_jsx("div", { className: "manual-head", children: "\u624B\u52A8\u590D\u5236\uFF08\u6D4F\u89C8\u5668\u4E0D\u7ED9\u526A\u8D34\u677F\u65F6\u7528\u8FD9\u4E2A\u6846\uFF09" }), _jsx("textarea", { readOnly: true, value: lastCopy, spellCheck: false, dir: "auto" })] }))] }), _jsxs("div", { className: "out-card", children: [_jsxs("div", { className: "out-head", children: [_jsx("h3", { children: "\u5E26\u9605\u8BFB\u65B9\u5411\u7684\u7F51\u9875\u9884\u89C8" }), _jsx("span", { className: "out-sub", children: "\u5355\u72EC\u4E00\u4EFD HTML\uFF1A\u6BB5\u7528 dir \u5B9A\u65B9\u5411\uFF0C\u56FA\u5B9A\u5757\u7528 dir=ltr + isolate" })] }), _jsxs("div", { className: "out-actions", children: [_jsx("button", { className: "mini on", onClick: copyHtml, children: "\u590D\u5236 HTML" }), _jsx("button", { className: "mini", onClick: () => setShowHtml((v) => !v), children: showHtml ? '收起源码' : '看源码' }), _jsx("button", { className: "mini", onClick: () => {
                                            const w = window.open('', '_blank');
                                            if (!w) {
                                                notify('浏览器拦截了新窗口；可先复制 HTML', 'warn');
                                                return;
                                            }
                                            w.document.open();
                                            w.document.write(htmlForDoc(doc.paras));
                                            w.document.close();
                                        }, children: "\u5728\u65B0\u7A97\u53E3\u6253\u5F00" })] }), showHtml && _jsx("textarea", { className: "out-text html", readOnly: true, value: htmlForDoc(doc.paras), spellCheck: false })] }), _jsxs("div", { className: "out-card log-card", children: [_jsxs("div", { className: "out-head", children: [_jsx("h3", { children: "\u64CD\u4F5C\u8BB0\u5F55" }), _jsx("span", { className: "out-sub", children: "\u770B\u7F16\u8F91\u64CD\u4F5C\u524D\u540E\u7684\u8D77\u70B9 / \u8D77\u70B9\u53D8\u5316" })] }), log.length === 0 ? (_jsx("div", { className: "inspect-empty", children: "\u8FD8\u6CA1\u6709\u64CD\u4F5C\u3002\u8BD5\u8BD5\u6539\u5B57\u3001\u5207\u65B9\u5411\u3001\u62C6\u6BB5\u6216\u5408\u6BB5\u3002" })) : (_jsx("ul", { className: "log-list", children: log.map((l) => (_jsxs("li", { children: [_jsx("span", { className: "log-op", children: l.op }), _jsx("span", { className: "log-note", children: l.note }), _jsxs("span", { className: "log-text", children: [l.before, " \u2192 ", l.after] })] }, l.id))) }))] })] }), _jsxs("section", { className: "accept", children: [_jsx("h3", { children: "\u4E24\u6761\u9A8C\u6536\u7559\u8A00" }), _jsxs("div", { className: "accept-grid", children: [_jsx(AcceptCard, { title: "\u624B\u673A\u5BBD\u5EA6\u65AD\u4E24\u884C", desc: "\u7A84\u680F\u5207\u5230\u624B\u673A\u5BBD\u5EA6 360px \u5DE6\u53F3\uFF0C\u6700\u540E\u4E00\u6BB5\u6B63\u597D\u6298\u6210\u4E24\u884C\uFF1B\u518D\u7A84\u5C31\u53D8\u4E09\u884C\u3001\u518D\u5BBD\u5C31\u6536\u6210\u4E00\u884C\u3002\u5728\u7F16\u8F91\u533A\u628A\u5149\u6807\u4ECE\u884C\u5C3E\u5F80\u56DE\u79FB\uFF0C\u770B\u5149\u6807\u5728\u7B2C 1/2 \u884C\u4E4B\u95F4\u8DF3\u3002", action: () => {
                                    loadPreset('mixed');
                                    setNarrowW(360);
                                    notify('已切到手机宽度 360px：最后一段折成两行，其他段的行数也跟着变');
                                }, label: "\u8F7D\u5165\u5E76\u8C03\u7A84" }), _jsx(AcceptCard, { title: "\u5F00\u5934\u4ECE\u6570\u5B57\u6539\u6210\u53F3\u5411\u5B57\u6BCD", desc: "\u8F7D\u5165\u300C\u6570\u5B57\u5F00\u5934 \u2192 \u53F3\u5411\u5B57\u6BCD\u300D\uFF0C\u5728\u6BB5 1 \u5F00\u5934\u63D2\u5165\u4E00\u4E2A\u963F\u62C9\u4F2F\u5B57\u6BCD\uFF08\u6216\u70B9\u4E0B\u9762\u7684\u6309\u94AE\uFF09\uFF0C\u770B\u201C\u6309\u5185\u5BB9\u201D\u65B9\u5411\u4ECE LTR \u7FFB\u6210 RTL\uFF0C\u4EE5\u53CA\u5149\u6807 / \u9009\u533A\u5728\u4E24\u680F\u91CC\u7684\u4F4D\u7F6E\u53D8\u5316\u3002", action: () => {
                                    loadPreset('flip');
                                    notify('已载入翻转示例：在段 1 的 0 号位置插入阿拉伯字母试试');
                                }, label: "\u8F7D\u5165\u7FFB\u8F6C\u793A\u4F8B" })] })] }), _jsx("div", { className: "notices", children: notices.map((n) => (_jsx("div", { className: `notice ${n.kind}`, children: n.text }, n.id))) })] }));
}
function SelectionInspector({ para, from, to, narrow, wide, pieces, }) {
    const states = markStates(para);
    const order = pieces
        .map((p, i) => ({ ...p, i }))
        .sort((a, b) => {
        if (a.start !== b.start)
            return a.start - b.start;
        return a.i - b.i;
    });
    const copyText = para.text.slice(from, to);
    return (_jsxs("div", { className: "inspect-body", children: [_jsxs("div", { className: "inspect-line", children: [_jsx("span", { className: "k", children: "\u5F55\u5165\u6B21\u5E8F" }), _jsxs("span", { className: "v", children: [from, "\u2013", to, " \u00B7 ", to - from, " \u5B57\u7B26 \u00B7 ", JSON.stringify(copyText)] })] }), _jsxs("div", { className: "inspect-line", children: [_jsx("span", { className: "k", children: "\u5206\u5757" }), _jsxs("span", { className: "v", children: ["\u5171 ", pieces.length, " \u5757\uFF1B", pieces.length > 1
                                ? '中间没有选中的字不会被染色（每块只画自己的矩形）'
                                : '单块'] })] }), order.map((p) => (_jsxs("div", { className: `piece-row ${p.island ? 'island' : ''} ${p.dir}`, children: [_jsxs("span", { className: "piece-no", children: ["\u5757 ", p.i + 1] }), _jsxs("span", { className: `piece-dir ${p.dir}`, children: [p.dir === 'rtl' ? 'RTL' : 'LTR', p.island ? ' · 固定块' : ''] }), _jsxs("span", { className: "piece-range", children: [p.start, "\u2013", p.end] }), _jsx("span", { className: "piece-text", children: JSON.stringify(p.text) })] }, p.i))), _jsxs("div", { className: "inspect-line", children: [_jsx("span", { className: "k", children: "\u5C4F\u5E55\u4F4D\u7F6E" }), _jsx("span", { className: "v", children: narrow
                            ? `窄栏：${narrow.pieces
                                .slice()
                                .sort((a, b) => a.screenRank - b.screenRank)
                                .map((p) => `块${p.screenRank}(${p.dir === 'rtl' ? 'R' : 'L'} ${JSON.stringify(p.text.slice(0, 8))})`)
                                .join(' → ')}（${narrow.totalLines} 行）`
                            : '窄栏测量中…' })] }), _jsxs("div", { className: "inspect-line", children: [_jsx("span", { className: "k", children: "\u5C4F\u5E55\u4F4D\u7F6E" }), _jsx("span", { className: "v", children: wide
                            ? `宽栏：${wide.pieces
                                .slice()
                                .sort((a, b) => a.screenRank - b.screenRank)
                                .map((p) => `块${p.screenRank}(${p.dir === 'rtl' ? 'R' : 'L'} ${JSON.stringify(p.text.slice(0, 8))})`)
                                .join(' → ')}（${wide.totalLines} 行）`
                            : '宽栏测量中…' })] }), states.length > 0 && (_jsxs("div", { className: "inspect-line", children: [_jsx("span", { className: "k", children: "\u56FA\u5B9A\u5757" }), _jsx("span", { className: "v", children: states
                            .map((s) => `${JSON.stringify(s.mark.asserted)}·${s.mark.start}–${s.mark.end}·${s.state}`)
                            .join('；') })] })), _jsxs("div", { className: "inspect-line", children: [_jsx("span", { className: "k", children: "\u7C98\u8D34\u5E94\u8BE5\u662F" }), _jsx("span", { className: "v mono", children: JSON.stringify(copyText) })] })] }));
}
function CaretPanel({ active, index, narrow, wide, sel, }) {
    if (!active) {
        return (_jsxs("div", { className: "caret-panel", children: [_jsx("div", { className: "caret-head", children: "\u5149\u6807 / \u9009\u533A\u53D8\u5316" }), _jsx("div", { className: "inspect-empty", children: "\u70B9\u8FDB\u4EFB\u4E00\u6BB5\uFF08\u6216\u70B9\u9884\u89C8\u91CC\u7684\u7247\u6BB5\uFF09\u540E\uFF0C\u8FD9\u91CC\u663E\u793A\u4E24\u680F\u5404\u81EA\u7684\u5149\u6807\u884C\u53F7\u4E0E\u9009\u533A\u884C\u53F7\u3002" })] }));
    }
    const dir = resolveDirection(active).dir;
    const nr = narrow?.caret;
    const wr = wide?.caret;
    const a = sel ? Math.min(sel.anchor, sel.focus) : null;
    const b = sel ? Math.max(sel.anchor, sel.focus) : null;
    return (_jsxs("div", { className: "caret-panel", children: [_jsxs("div", { className: "caret-head", children: ["\u5149\u6807 / \u9009\u533A \u00B7 \u6BB5 ", index, " ", _jsx("span", { className: `dir-chip ${dir}`, children: dir === 'rtl' ? 'RTL' : 'LTR' })] }), _jsxs("div", { className: "caret-grid", children: [_jsxs("div", { className: "caret-cell", children: [_jsx("span", { className: "k", children: "\u7A84\u680F" }), nr ? (_jsxs("span", { className: "v", children: ["\u5149\u6807\u5728\u7B2C ", nr.line, " / ", nr.totalLines, " \u884C \u00B7 \u6C34\u5E73 ", Math.round(nr.left), "px", sel && a !== b ? ` · 选区 ${a}–${b}` : sel ? ` · 插入点 ${sel.anchor}` : ''] })) : (_jsx("span", { className: "v", children: "\u65E0\u5149\u6807" }))] }), _jsxs("div", { className: "caret-cell", children: [_jsx("span", { className: "k", children: "\u5BBD\u680F" }), wr ? (_jsxs("span", { className: "v", children: ["\u5149\u6807\u5728\u7B2C ", wr.line, " / ", wr.totalLines, " \u884C \u00B7 \u6C34\u5E73 ", Math.round(wr.left), "px", sel && a !== b ? ` · 选区 ${a}–${b}` : sel ? ` · 插入点 ${sel.anchor}` : ''] })) : (_jsx("span", { className: "v", children: "\u65E0\u5149\u6807" }))] }), _jsxs("div", { className: "caret-cell", children: [_jsx("span", { className: "k", children: "\u8BF4\u660E" }), _jsx("span", { className: "v", children: sel && a != null && b != null && a !== b
                                    ? `选区 ${a}–${b}（${b - a} 字符）跨 ${narrow?.pieces.length ?? 0} / ${wide?.pieces.length ?? 0} 个屏幕块`
                                    : sel
                                        ? `插入点 ${sel.anchor}，两栏行号不同是因为栏宽不同导致折行位置不同`
                                        : '在编辑区或预览里放一个插入点' })] })] })] }));
}
function AcceptCard({ title, desc, action, label, }) {
    return (_jsxs("div", { className: "accept-card", children: [_jsx("div", { className: "accept-title", children: title }), _jsx("div", { className: "accept-desc", children: desc }), _jsx("button", { className: "mini on", onClick: action, children: label })] }));
}
