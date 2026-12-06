import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { graphemes, markStates, resolveDirection, snapOffset, } from '../model';
const DIR_OPTIONS = [
    { value: 'auto', label: '按内容', hint: '按第一个强字符自动判断' },
    { value: 'ltr', label: '左起', hint: '强制整段从左往右' },
    { value: 'rtl', label: '右起', hint: '强制整段从右往左' },
];
export function ParaEditor({ para, index, active, jump, editorRef, onChangeText, onDirection, onMarkSelection, onRemoveMark, onReaffirmMark, onRepinMark, onSplitAt, onMergeDown, onDeletePara, onFocusPara, onSelectionChange, onNotice, }) {
    const ref = useRef(null);
    const [sel, setSel] = useState({ from: 0, to: 0, caret: null });
    const [fixOpen, setFixOpen] = useState(null);
    const [fixFrom, setFixFrom] = useState(0);
    const [fixTo, setFixTo] = useState(0);
    const [anchorToast, setAnchorToast] = useState(null);
    const [splitToast, setSplitToast] = useState(null);
    const res = resolveDirection(para);
    const dir = res.dir;
    const states = markStates(para);
    const issues = states.filter((s) => s.state !== 'valid');
    const syncSel = () => {
        const el = ref.current;
        if (!el)
            return;
        const from = el.selectionStart ?? 0;
        const to = el.selectionEnd ?? 0;
        setSel({ from, to, caret: from === to ? from : null });
        onSelectionChange(para.id, from, to);
    };
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el)
            return;
        el.style.height = 'auto';
        el.style.height = `${Math.max(64, el.scrollHeight)}px`;
    }, [para.text]);
    useEffect(() => {
        const el = ref.current;
        if (!el || !jump || jump.paraId !== para.id)
            return;
        el.focus();
        el.setSelectionRange(jump.from, jump.to);
        setSel({
            from: jump.from,
            to: jump.to,
            caret: jump.from === jump.to ? jump.from : null,
        });
        onSelectionChange(para.id, jump.from, jump.to);
        const t = window.setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 40);
        return () => window.clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [jump, para.id]);
    const caretChar = useMemo(() => {
        if (sel.caret == null)
            return null;
        const c = sel.caret;
        if (c === 0)
            return '段首之前';
        if (c >= para.text.length)
            return '段尾之后';
        const g = graphemes(para.text).find((x) => x.start <= c && x.end > c);
        if (!g)
            return null;
        return `“${g.text}” 第 ${g.start}–${g.end}`;
    }, [sel.caret, para.text]);
    const selLabel = sel.from === sel.to
        ? sel.caret == null
            ? `选区 ${sel.from}–${sel.to}`
            : `插入点 ${sel.from}`
        : `选区 ${sel.from}–${sel.to} · ${sel.to - sel.from} 字符`;
    const liveSel = () => {
        const el = ref.current;
        if (!el)
            return { from: sel.from, to: sel.to, caret: sel.caret };
        const from = el.selectionStart ?? 0;
        const to = el.selectionEnd ?? 0;
        return { from, to, caret: from === to ? from : null };
    };
    const splitHere = () => {
        const live = liveSel();
        const at = snapOffset(para.text, live.caret ?? live.to);
        if (at <= 0 || at >= para.text.length) {
            onNotice('拆分点必须在段内：把光标放在想切开的位置（段首段尾不能拆）', 'warn');
            return;
        }
        if (crossingMarks().length) {
            setSplitToast(`切口落在固定块 ${crossingMarks().map((m) => JSON.stringify(m.asserted)).join('、')} 中间：` +
                '两半各留一段标记，都标成"拆段时切开"，可点"原地修正"重新钉住完整的编号。');
            window.setTimeout(() => setSplitToast(null), 6000);
        }
        onSplitAt(para.id, at);
    };
    const crossingMarks = () => {
        const live = liveSel();
        const at = snapOffset(para.text, live.caret ?? live.to);
        return para.marks.filter((m) => m.start < at && m.end > at);
    };
    const insertAtSelection = (text) => {
        const el = ref.current;
        if (!el)
            return;
        const from = el.selectionStart ?? 0;
        const to = el.selectionEnd ?? 0;
        const next = para.text.slice(0, from) + text + para.text.slice(to);
        el.focus();
        onChangeText(para.id, next);
        const caret = from + text.length;
        requestAnimationFrame(() => {
            const cur = ref.current;
            if (!cur)
                return;
            cur.setSelectionRange(caret, caret);
            cur.scrollTop = cur.scrollHeight;
            setSel({ from: caret, to: caret, caret });
        });
        setAnchorToast(`已在 ${from} 位置插入 ${JSON.stringify(text)}：段首从数字变成了${text.trim() ? '字母' : '空'}，看方向栏与预览`);
        window.setTimeout(() => setAnchorToast(null), 5200);
    };
    const openFix = (markId, from, to) => {
        setFixOpen(markId);
        setFixFrom(Math.max(0, Math.min(from, para.text.length)));
        setFixTo(Math.max(0, Math.min(to, para.text.length)));
    };
    return (_jsxs("section", { className: `para ${active ? 'para-active' : ''}`, "data-para": para.id, "data-index": index, "data-dir": dir, onFocusCapture: () => onFocusPara(para.id), "aria-label": `段 ${index + 1}`, children: [_jsxs("header", { className: "para-head", children: [_jsx("span", { className: "para-no", children: index + 1 }), _jsx("span", { className: `dir-chip ${dir}`, children: dir === 'rtl' ? 'RTL · 右起' : 'LTR · 左起' }), _jsx("span", { className: "dir-reason", "data-first-strong": res.strong?.char ?? '', children: dirReason(para) }), _jsx("span", { className: "spacer" }), _jsx("div", { className: "dir-toggle", role: "group", "aria-label": "\u6BB5\u843D\u9605\u8BFB\u65B9\u5411", children: DIR_OPTIONS.map((o) => (_jsx("button", { className: `mini ${para.direction === o.value ? 'on' : ''}`, onClick: () => onDirection(para.id, o.value), title: o.hint, "aria-pressed": para.direction === o.value, children: o.label }, o.value))) })] }), para.tag && _jsx("div", { className: "para-tag", children: para.tag }), anchorToast && _jsx("div", { className: "anchor-toast", children: anchorToast }), splitToast && _jsx("div", { className: "anchor-toast warn", children: splitToast }), _jsx("textarea", { ref: (el) => {
                    ref.current = el;
                    editorRef(para.id, el);
                }, className: "para-text", dir: dir, spellCheck: false, rows: 2, "aria-label": `段 ${index + 1} 的留言文本`, value: para.text, placeholder: "\u5728\u8FD9\u4E00\u6BB5\u8F93\u5165\u7559\u8A00\u2026", onChange: (e) => {
                    onChangeText(para.id, e.currentTarget.value);
                    syncSel();
                }, onSelect: syncSel, onKeyUp: syncSel, onClick: syncSel, onMouseUp: syncSel, onBlur: syncSel }), _jsx(LogicalRuler, { para: para, from: sel.from, to: sel.to }), _jsxs("div", { className: "para-meta", children: [_jsxs("span", { className: "meta-sel", children: ["\u7F16\u8F91\u533A\uFF1A", selLabel, caretChar && _jsxs("span", { className: "meta-char", children: [" \u00B7 \u5149\u6807\u5728 ", caretChar] })] }), _jsx("span", { className: "spacer" }), _jsx("button", { className: "mini", onMouseDown: (e) => e.preventDefault(), onClick: () => {
                            const live = liveSel();
                            onMarkSelection(para.id, live.from, live.to);
                        }, title: "\u628A\u7F16\u8F91\u5668\u91CC\u9009\u4E2D\u7684\u6587\u5B57\u6807\u6210\u59CB\u7EC8\u4ECE\u5DE6\u8BFB\u7684\u56FA\u5B9A\u5757", children: "\u6807\u8BB0\u9009\u4E2D\u4E3A\u56FA\u5B9A\u5757" }), _jsx("button", { className: "mini", onMouseDown: (e) => e.preventDefault(), onClick: splitHere, title: "\u5728\u7F16\u8F91\u5668\u63D2\u5165\u70B9\u5904\u62C6\u5206\u672C\u6BB5", children: "\u5728\u63D2\u5165\u70B9\u62C6\u5206" }), issues.length > 0 && (_jsxs("button", { className: "mini warn", onClick: () => {
                            const st = issues[0];
                            openFix(st.mark.id, st.mark.start, st.mark.end);
                        }, children: ["\u4FEE\u6B63 ", issues.length, " \u4E2A\u5931\u6548\u6807\u8BB0"] })), para.text.trimStart().length > 0 && /^[\d0-9]/.test(para.text.trimStart()) && (_jsx("button", { className: "mini", onClick: () => {
                            const el = ref.current;
                            if (el) {
                                el.focus();
                                el.setSelectionRange(0, 0);
                                setSel({ from: 0, to: 0, caret: 0 });
                            }
                            insertAtSelection('م');
                        }, title: "\u5728\u6BB5\u9996\u63D2\u5165\u4E00\u4E2A\u963F\u62C9\u4F2F\u5B57\u6BCD\uFF0C\u89C2\u5BDF\u81EA\u52A8\u65B9\u5411\u4ECE LTR \u7FFB\u6210 RTL", children: "\u6BB5\u9996\u63D2\u963F\u62C9\u4F2F\u5B57\u6BCD" })), _jsx("button", { className: "mini", onClick: () => onMergeDown(para.id), title: "\u628A\u4E0B\u4E00\u6BB5\u5E76\u5165\u672C\u6BB5", children: "\u5E76\u5165\u4E0B\u4E00\u6BB5" }), _jsx("button", { className: "mini danger", onClick: () => onDeletePara(para.id), title: "\u5220\u9664\u6574\u6BB5", children: "\u5220\u6BB5" })] }), para.marks.length > 0 && (_jsx("div", { className: "marks", children: states.map((st) => (_jsxs("div", { className: `mark-card ${st.state}`, children: [_jsx("span", { className: "mark-swatch", "aria-hidden": true }), _jsxs("span", { className: "mark-main", children: [_jsx("span", { className: "mark-text", children: JSON.stringify(st.mark.asserted || '') }), _jsxs("span", { className: "mark-range", children: ["\u5F55\u5165\u4F4D\u7F6E ", st.mark.start, "\u2013", st.mark.end] }), st.state === 'valid' ? (_jsxs("span", { className: "mark-status ok", children: [st.mark.issue === 'split' ? '拆分后的半块，仍有效' : '仍有效', " \u00B7 \u8D77\u59CB ", st.mark.start, "\uFF0C\u7ED3\u675F ", st.mark.end] })) : (_jsxs("span", { className: `mark-status ${st.state}`, children: [st.state === 'gone' ? '已失效' : st.state === 'truncated' ? '边界被删减，部分失效' : '内容被改，已失效', "\uFF1A", st.detail] }))] }), (st.state === 'edited' || st.state === 'truncated' || st.mark.issue === 'split') && (_jsxs(_Fragment, { children: [_jsx("button", { className: "mini fix", onClick: () => openFix(st.mark.id, st.mark.start, st.mark.end), children: "\u539F\u5730\u4FEE\u6B63" }), _jsx("button", { className: "mini", onClick: () => onReaffirmMark(para.id, st.mark.id), children: "\u91C7\u7528\u5F53\u524D\u8303\u56F4" })] })), st.state === 'gone' && (_jsx("button", { className: "mini fix", onClick: () => onRemoveMark(para.id, st.mark.id), children: "\u6E05\u9664\u5931\u6548\u6807\u8BB0" })), st.state === 'valid' && (_jsx("button", { className: "mini", onClick: () => onRemoveMark(para.id, st.mark.id), children: "\u53BB\u6389\u6807\u8BB0" }))] }, st.mark.id))) })), fixOpen && (_jsx(FixPanel, { para: para, markId: fixOpen, from: fixFrom, to: fixTo, onFrom: setFixFrom, onTo: setFixTo, onClose: () => setFixOpen(null), onRepin: () => {
                    onRepinMark(para.id, fixOpen, Math.min(fixFrom, fixTo), Math.max(fixFrom, fixTo));
                    setFixOpen(null);
                }, onRemove: () => {
                    onRemoveMark(para.id, fixOpen);
                    setFixOpen(null);
                } }))] }));
}
function dirReason(p) {
    const r = resolveDirection(p);
    if (p.direction !== 'auto')
        return '手动指定，忽略内容';
    if (r.fallback)
        return '没有字母类强字符 → 默认左起';
    return `按首个字母 “${r.strong?.char}” ${r.code}`;
}
function LogicalRuler({ para, from, to }) {
    const len = para.text.length;
    if (len === 0)
        return _jsx("div", { className: "ruler ruler-empty", children: "\uFF08\u7A7A\u6BB5\uFF1A\u6CA1\u6709\u53EF\u6620\u5C04\u7684\u5B57\u7B26\uFF09" });
    const a = Math.min(from, to);
    const b = Math.max(from, to);
    const pct = (v) => `${(v / len) * 100}%`;
    const marks = para.marks.filter((m) => m.end > m.start);
    return (_jsxs("div", { className: "ruler", "aria-label": "\u6309\u5F55\u5165\u6B21\u5E8F\u7684\u5B57\u7B26\u4F4D\u7F6E\u6761", children: [marks.map((m) => (_jsx("span", { className: "ruler-mark", style: { left: pct(m.start), width: pct(m.end - m.start) }, title: `固定块 ${JSON.stringify(m.asserted)}` }, m.id))), a !== b && (_jsx("span", { className: "ruler-sel", style: { left: pct(a), width: pct(b - a) }, title: `选区 ${a}–${b}` })), _jsx("span", { className: "ruler-tick start", children: "0" }), _jsx("span", { className: "ruler-tick mid", children: Math.floor(len / 2) }), _jsx("span", { className: "ruler-tick end", children: len })] }));
}
function FixPanel({ para, markId, from, to, onFrom, onTo, onClose, onRepin, onRemove, }) {
    const st = markStates(para).find((s) => s.mark.id === markId);
    if (!st)
        return null;
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    const current = para.text.slice(lo, hi);
    const valid = hi > lo && current.length > 0;
    return (_jsxs("div", { className: "fix-panel", children: [_jsxs("div", { className: "fix-head", children: ["\u539F\u5730\u4FEE\u6B63\u56FA\u5B9A\u5757 ", _jsx("code", { children: JSON.stringify(st.mark.asserted) }), _jsx("span", { className: "spacer" }), _jsx("button", { className: "mini", onClick: onClose, children: "\u5173\u95ED" })] }), _jsxs("div", { className: "fix-sentence", dir: resolveDirection(para).dir, children: [para.text.slice(0, lo), _jsx("span", { className: "fix-hl", children: current || '∅' }), para.text.slice(hi)] }), _jsxs("div", { className: "fix-row", children: [_jsxs("label", { children: ["\u8D77\u70B9", _jsx("input", { type: "number", min: 0, max: para.text.length, value: lo, onChange: (e) => onFrom(Math.max(0, Math.min(para.text.length, Number(e.target.value)))) })] }), _jsxs("label", { children: ["\u7EC8\u70B9", _jsx("input", { type: "number", min: 0, max: para.text.length, value: hi, onChange: (e) => onTo(Math.max(0, Math.min(para.text.length, Number(e.target.value)))) })] }), _jsxs("span", { className: "fix-num", children: [lo, "\u2013", hi, " \u00B7 ", JSON.stringify(current || ''), " \u00B7 ", hi - lo, " \u5B57\u7B26"] })] }), _jsxs("div", { className: "fix-actions", children: [_jsx("button", { className: "mini on", disabled: !valid, onClick: onRepin, children: "\u91CD\u65B0\u9489\u5230\u8FD9\u6BB5\u6587\u5B57" }), _jsx("button", { className: "mini danger", onClick: onRemove, children: "\u5220\u9664\u8FD9\u4E2A\u6807\u8BB0" }), _jsx("span", { className: "fix-tip", children: valid
                            ? '重新钉住后，固定块以当前范围内的字为准。'
                            : '范围为空的修正会删除这个固定块。' })] })] }));
}
