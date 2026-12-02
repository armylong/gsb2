import { useEffect, useRef } from 'react';
import type { UnsupportedMark } from '../braille/types';

export interface TextSelection {
  start: number;
  end: number;
}

interface SourceEditorProps {
  value: string;
  selection: TextSelection;
  unsupported: UnsupportedMark[];
  textareaRef: React.RefObject<HTMLTextAreaElement>;
  onChange: (value: string) => void;
  onSelectionChange: (sel: TextSelection) => void;
}

/**
 * 原文编辑器：真实 textarea 负责输入与原生选区（文字透明、光标可见），
 * 下层镜像 <div> 用完全一致的排版参数渲染，负责选区底色与不支持字符标注，
 * 从而保证高亮位置与浏览器原生断行严格一致。
 */
export function SourceEditor({ value, selection, unsupported, textareaRef, onChange, onSelectionChange }: SourceEditorProps) {
  const mirrorInnerRef = useRef<HTMLDivElement>(null);
  const badByOffset = new Map(unsupported.map((u) => [u.offset, u]));

  const syncFromDom = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    onSelectionChange({ start: ta.selectionStart ?? 0, end: ta.selectionEnd ?? 0 });
  };

  const syncScroll = () => {
    const ta = textareaRef.current;
    const inner = mirrorInnerRef.current;
    if (!ta || !inner) return;
    inner.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
  };

  // 拖拽选择过程中 selectionchange 持续触发，保证镜像高亮实时跟随
  useEffect(() => {
    const onSelChange = () => {
      const ta = textareaRef.current;
      if (ta && document.activeElement === ta) syncFromDom();
    };
    document.addEventListener('selectionchange', onSelChange);
    return () => document.removeEventListener('selectionchange', onSelChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 构建镜像节点：按码点遍历，叠加 选区 / 不支持 标注
  const nodes: React.ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < value.length) {
    const cp = value.codePointAt(i) as number;
    const ch = String.fromCodePoint(cp);
    const len = ch.length;
    const inSel = selection.end > i && selection.start < i + len;
    const bad = badByOffset.get(i);
    let node: React.ReactNode = ch;
    if (bad) {
      node = (
        <span className="mirror-bad" title={bad.reason} key={`b${key}`}>
          {ch}
        </span>
      );
    }
    if (inSel) {
      node = (
        <span className="mirror-sel" key={`s${key}`}>
          {node}
        </span>
      );
    }
    nodes.push(<span key={key++}>{node}</span>);
    i += len;
  }

  return (
    <div className="source-editor">
      <div className="source-mirror-clip" aria-hidden="true">
        <div ref={mirrorInnerRef} className="source-mirror-inner">
          {nodes}
          {'\n'}
        </div>
      </div>
      <textarea
        ref={textareaRef}
        className="source-input"
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="soft"
        placeholder="在此输入或粘贴英文原文（支持 A–Z、0–9、空格与常用标点）…"
        onChange={(e) => {
          onChange(e.target.value);
          onSelectionChange({ start: e.target.selectionStart ?? 0, end: e.target.selectionEnd ?? 0 });
        }}
        onSelect={syncFromDom}
        onClick={syncFromDom}
        onKeyUp={syncFromDom}
        onScroll={syncScroll}
        aria-label="原文编辑区"
      />
    </div>
  );
}
