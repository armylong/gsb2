import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { locateOffset, measureCaret, chunkPara, offsetAtPoint, countLines, } from '../previewUtil';
import { selectionPieces, resolveDirection, } from '../model';
/** Distance in logical offsets from the pointer to the nearest chunk with text. */
function nearestTextChunk(chunks, offset) {
    let best = null;
    let bestDist = Infinity;
    for (const c of chunks) {
        if (c.kind === 'space' || !c.text)
            continue;
        const d = offset < c.start ? c.start - offset : offset > c.end ? offset - c.end : 0;
        if (d < bestDist) {
            bestDist = d;
            best = c;
        }
    }
    return best;
}
function closestToken(chunks, offset) {
    const at = chunks.find((c) => offset >= c.start && offset < c.end) ??
        (chunks.length ? chunks[chunks.length - 1] : null);
    if (!at)
        return null;
    if (at.kind !== 'space')
        return at;
    const i = chunks.indexOf(at);
    for (let j = i + 1; j < chunks.length; j++)
        if (chunks[j].kind !== 'space' && chunks[j].text)
            return chunks[j];
    for (let j = i - 1; j >= 0; j--)
        if (chunks[j].kind !== 'space' && chunks[j].text)
            return chunks[j];
    return null;
}
function PreviewPara({ paneId, para, index, sel, active, onSelect, onPickChunk, registerBlock, onMeasure, }) {
    const blockRef = useRef(null);
    const [boxes, setBoxes] = useState([]);
    const [caret, setCaret] = useState(null);
    const [lines, setLines] = useState(0);
    const [dragging, setDragging] = useState(false);
    const press = useRef(null);
    const lastSig = useRef('');
    const resolution = resolveDirection(para);
    const dir = resolution.dir;
    const mode = resolution.mode;
    const chunks = chunkPara(para);
    const selected = sel && sel.paraId === para.id ? sel : null;
    const a = selected ? Math.min(selected.anchor, selected.focus) : 0;
    const b = selected ? Math.max(selected.anchor, selected.focus) : 0;
    const measure = useCallback(() => {
        const block = blockRef.current;
        if (!block)
            return;
        const rect = block.getBoundingClientRect();
        const totalLines = para.text.length ? countLines(block) : 0;
        void rect;
        let nextBoxes = [];
        const pieces = [];
        if (selected && a < b && para.text.length) {
            const pcs = selectionPieces(para, a, b);
            for (let pi = 0; pi < pcs.length; pi++) {
                const piece = pcs[pi];
                const s = locateOffset(block, piece.start);
                const e = locateOffset(block, piece.end);
                const rects = [];
                if (s && e) {
                    const r = document.createRange();
                    r.setStart(s.node, Math.min(s.offset, s.node.data.length));
                    r.setEnd(e.node, Math.min(e.offset, e.node.data.length));
                    for (const cr of Array.from(r.getClientRects())) {
                        if (cr.width <= 0 || cr.height <= 0)
                            continue;
                        const box = {
                            left: cr.left - rect.left,
                            top: cr.top - rect.top,
                            width: cr.width,
                            height: cr.height,
                            piece: pi,
                        };
                        nextBoxes.push(box);
                        rects.push({ left: box.left, top: box.top, width: box.width, height: box.height, line: 0 });
                    }
                }
                pieces.push({
                    start: piece.start,
                    end: piece.end,
                    dir: piece.dir,
                    island: piece.island,
                    text: piece.text,
                    rects,
                    screenRank: 0,
                });
            }
            // assign screen ranks: top band first, then left→right
            pieces.forEach((pm) => {
                const minTop = pm.rects.reduce((t, r) => Math.min(t, r.top), Infinity);
                const minLeft = pm.rects.reduce((l, r) => Math.min(l, r.left), Infinity);
                pm._top = minTop;
                pm._left = minLeft;
            });
            const sorted = pieces
                .slice()
                .sort((x, y) => {
                const xt = x._top;
                const yt = y._top;
                if (Math.abs(xt - yt) > 4)
                    return xt - yt;
                const xl = x._left;
                const yl = y._left;
                return xl - yl;
            });
            sorted.forEach((pm, i) => {
                const hit = pieces.find((x) => x.start === pm.start && x.end === pm.end);
                if (hit)
                    hit.screenRank = i + 1;
            });
            // line numbers for rects: count distinct tops up to this rect
            const tops = Array.from(new Set(nextBoxes.map((bx) => Math.round(bx.top)))).sort((x, y) => x - y);
            for (const pm of pieces) {
                for (const r of pm.rects) {
                    const li = tops.findIndex((t) => Math.abs(t - Math.round(r.top)) < 2);
                    r.line = li + 1;
                }
            }
        }
        setBoxes(nextBoxes);
        let nextCaret = null;
        if (selected && para.text.length) {
            const focus = selected.focus;
            nextCaret = measureCaret(block, focus, para.text.length);
            if (nextCaret)
                nextCaret = { ...nextCaret, line: Math.max(1, nextCaret.line), totalLines };
        }
        setCaret(nextCaret);
        setLines(totalLines);
        const sig = [
            paneId,
            para.text.length,
            a,
            b,
            selected ? 1 : 0,
            totalLines,
            nextCaret ? nextCaret.line : -1,
            Math.round(rect.width),
            Math.round(rect.height),
            nextBoxes.length,
            pieces.map((p) => `${p.start}:${p.end}:${p.screenRank}`).join('|'),
        ].join('/');
        if (onMeasure && sig !== lastSig.current) {
            lastSig.current = sig;
            onMeasure({ paneId, paraId: para.id, totalLines, caret: nextCaret, pieces });
        }
    }, [a, b, onMeasure, paneId, para, selected]);
    useLayoutEffect(() => {
        measure();
    }, [measure, para.text, para.marks, para.direction, sel]);
    useEffect(() => {
        const block = blockRef.current;
        if (!block)
            return;
        const ro = new ResizeObserver(() => measure());
        ro.observe(block);
        return () => ro.disconnect();
    }, [measure]);
    const setRef = (el) => {
        blockRef.current = el;
        if (el)
            el.__logical = para.text.length;
        registerBlock?.(`${paneId}:${para.id}`, el);
    };
    useLayoutEffect(() => {
        const block = blockRef.current;
        if (block)
            block.__logical = para.text.length;
    }, [para.text.length]);
    const onPointerDown = (e) => {
        if (e.button !== 0 || !para.text.length)
            return;
        const block = blockRef.current;
        if (!block)
            return;
        const off = offsetAtPoint(block, e.clientX, e.clientY, para.text.length);
        if (off == null)
            return;
        const snapped = Math.min(para.text.length, Math.max(0, off));
        press.current = { anchor: snapped, moved: false, pointerId: e.pointerId };
        onSelect(para.id, snapped, snapped, false);
        try {
            e.currentTarget.setPointerCapture(e.pointerId);
        }
        catch {
            /* ignore */
        }
        setDragging(true);
        e.preventDefault();
    };
    const onPointerMove = (e) => {
        const p = press.current;
        const block = blockRef.current;
        if (!p || !block)
            return;
        const off = offsetAtPoint(block, e.clientX, e.clientY, para.text.length);
        if (off == null)
            return;
        const focus = Math.min(para.text.length, Math.max(0, off));
        if (!p.moved && Math.abs(focus - p.anchor) > 0)
            p.moved = true;
        if (p.moved)
            onSelect(para.id, p.anchor, focus, false);
    };
    const onPointerUp = (e) => {
        const p = press.current;
        press.current = null;
        setDragging(false);
        if (!p)
            return;
        try {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        catch {
            /* ignore */
        }
        if (p.moved) {
            const block = blockRef.current;
            const off = block ? offsetAtPoint(block, e.clientX, e.clientY, para.text.length) : null;
            const focus = off == null ? p.anchor : Math.min(para.text.length, Math.max(0, off));
            onSelect(para.id, p.anchor, focus, true);
            return;
        }
        const token = closestToken(chunks, p.anchor) ?? nearestTextChunk(chunks, p.anchor);
        if (token && token.text.trim().length) {
            onPickChunk(para.id, token.start, token.end);
        }
        else {
            onSelect(para.id, p.anchor, p.anchor, true);
        }
    };
    const gutter = para.text.length === 0
        ? '空段'
        : `${dir === 'rtl' ? '右起 RTL' : '左起 LTR'}\u00a0·\u00a0${lines} 行`;
    return (_jsxs("div", { className: `pm ${active ? 'pm-active' : ''}`, children: [_jsxs("div", { className: "pm-gutter", children: [_jsxs("span", { className: "pm-index", children: ["\u6BB5", index + 1] }), _jsx("span", { className: `pm-dir ${dir}`, children: gutter }), mode === 'manual' && (_jsx("span", { className: `pm-mode ${para.direction}`, children: para.direction === 'rtl' ? '手动右起' : para.direction === 'ltr' ? '手动左起' : '手动' })), mode === 'auto' && _jsx("span", { className: "pm-mode auto", children: "\u6309\u5185\u5BB9" }), para.tag && _jsx("span", { className: "pm-tag", children: para.tag })] }), _jsxs("div", { ref: setRef, className: `pm-text ${dragging ? 'pm-dragging' : ''}`, dir: dir, "data-pane": paneId, "data-para-index": index + 1, "data-dir": dir, style: { textAlign: dir === 'rtl' ? 'right' : 'left' }, onPointerDown: onPointerDown, onPointerMove: onPointerMove, onPointerUp: onPointerUp, onPointerCancel: () => {
                    press.current = null;
                    setDragging(false);
                }, children: [para.text.length === 0 ? (_jsx("span", { className: "pm-empty", children: "\uFF08\u7A7A\u6BB5 \u00B7 \u65E0\u5B57\u7B26\uFF09" })) : (chunks.map((c, i) => c.kind === 'island' ? (_jsx("span", { className: "chunk island", "data-o": c.start, dir: "ltr", title: "\u59CB\u7EC8\u4ECE\u5DE6\u8BFB\u7684\u56FA\u5B9A\u5757", children: c.text }, i)) : (_jsx("span", { className: `chunk ${c.kind}`, "data-o": c.start, children: c.text }, i)))), boxes.map((bx, i) => (_jsx("span", { className: "hl", style: {
                            left: bx.left,
                            top: bx.top,
                            width: bx.width,
                            height: bx.height,
                        } }, `hl${i}`))), boxes.length > 0 &&
                        boxes
                            .filter((bx, i) => boxes.findIndex((x) => x.piece === bx.piece) === i)
                            .map((bx, i) => (_jsx("span", { className: "hl-badge", style: { left: bx.left - 1, top: bx.top - 12 }, children: bx.piece + 1 }, `badge${i}`))), caret && (_jsx("span", { className: "caret", style: { left: Math.max(0, caret.left - 1), top: caret.top, height: caret.height }, title: `光标 · 第 ${caret.line} 行` })), caret && (_jsxs("span", { className: "caret-tag", style: { left: Math.max(0, caret.left + 3), top: caret.top - 13 }, children: ["\u5149\u6807 L", caret.line] }))] })] }));
}
export function PreviewPane({ paneId, width, paras, sel, activeId, onSelect, onPickChunk, registerBlock, onMeasure, }) {
    return (_jsxs("div", { className: "pane", style: { width }, children: [_jsxs("div", { className: "pane-head", children: [_jsx("span", { className: "pane-title", children: width >= 420 ? '宽栏预览' : '窄栏预览' }), _jsxs("span", { className: "pane-width", children: [width, "px"] })] }), _jsx("div", { className: "pane-body", children: paras.map((p, i) => (_jsx(PreviewPara, { paneId: paneId, para: p, index: i, sel: sel, active: activeId === p.id, onSelect: onSelect, onPickChunk: onPickChunk, registerBlock: registerBlock, onMeasure: onMeasure }, p.id))) })] }));
}
