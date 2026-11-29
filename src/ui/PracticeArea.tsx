import { useEffect, useRef } from 'react';
import type { LabController } from '../hooks/useLab.js';
import { buildCodeIndex, getLayout } from '../engine/layouts.js';
import { readSelection, writeSelection } from './domSelection.js';

interface Props {
  lab: LabController;
}

/**
 * 练习框：
 * - 实体键（布局里有定义的 code）拦截后走虚拟重音引擎，阻止浏览器默认输入
 * - 中文 IME 组字期间不拦截，上屏走 external 旁路，不触发重音规则
 * - 粘贴/外部改动同样走 external 旁路
 */
export function PracticeArea({ lab }: Props) {
  const { state, pressKey, pressBackspace, syncSelection, applyExternal } = lab;
  const ref = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);

  // 引擎是唯一数据源：把文字与选区写回 DOM（仅在不一致时，避免打断输入）
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.value !== state.doc.text) {
      el.value = state.doc.text;
    }
    writeSelection(el, state.doc.anchor, state.doc.focus);
  }, [state.doc]);

  const layout = getLayout(state.layoutId);
  const codeIndex = buildCodeIndex(layout);

  return (
    <div className="practice">
      <div className="practice-head">
        <span className="practice-title">练习框（焦点在这里时实体键直接生效）</span>
        <span className="practice-meta">
          {state.pending
            ? `等待中：${state.pending.symbol}（下一个字母组合，空格出单独符号，退格取消）`
            : '无等待中的重音'}
        </span>
      </div>
      <textarea
        ref={ref}
        className="practice-box"
        rows={5}
        placeholder="先点重音键（或按对应实体键），再打字母试试 á；也可以直接用中文输入法或粘贴文本"
        onKeyDown={(e) => {
          // IME 组字期间完全交还浏览器（含组字中的退格），等 compositionEnd 走旁路
          if (composingRef.current || e.ctrlKey || e.metaKey || e.altKey) return;
          if (e.code === 'Backspace') {
            e.preventDefault();
            pressBackspace();
            return;
          }
          if (e.code === 'Tab') return; // 允许焦点离开
          if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') return;
          const keyDef = codeIndex.get(e.code);
          if (keyDef) {
            e.preventDefault();
            pressKey(e.code, e.shiftKey);
          }
        }}
        onSelect={(e) => {
          const el = e.currentTarget;
          const { anchor, focus } = readSelection(el);
          if (anchor !== state.doc.anchor || focus !== state.doc.focus) {
            syncSelection(anchor, focus);
          }
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          const el = e.currentTarget;
          const { anchor, focus } = readSelection(el);
          applyExternal(el.value, anchor, focus, '中文输入法上屏（不触发虚拟重音）');
        }}
        onChange={(e) => {
          const el = e.currentTarget;
          // IME 组字中的中间态等 compositionEnd 再处理
          if (composingRef.current) return;
          // 引擎驱动的按键都 preventDefault 了，走到这里的一定是外部输入/粘贴/系统删除
          if (el.value === state.doc.text) return;
          const { anchor, focus } = readSelection(el);
          const kind =
            Array.from(el.value).length >= Array.from(state.doc.text).length
              ? '外部输入/粘贴'
              : '外部删除';
          applyExternal(el.value, anchor, focus, `${kind}（不触发虚拟重音规则）`);
        }}
      />
      <div className="practice-hint">
        中文 IME 与粘贴走旁路：进入练习框时会清掉等待中的重音，也不会被记进可回放序列。
      </div>
    </div>
  );
}
