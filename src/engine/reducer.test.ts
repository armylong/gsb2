import { describe, expect, it } from 'vitest';
import { createInitialState, labReducer } from './reducer.js';
import { buildCodeIndex, getLayout } from './layouts.js';
import { buildReplay } from './replay.js';
import type { EngineAction, ReplayEvent } from './types.js';

let seq = 0;
/** 用实体 code 造事件，同时解析成当前布局的 keyId */
function key(_layoutId: string, code: string, shifted = false): ReplayEvent {
  return { seq: ++seq, type: 'key', code, shifted, at: 0 };
}
const backspace = (): ReplayEvent => ({ seq: ++seq, type: 'backspace', at: 0 });

function actionOf(layoutId: string, e: ReplayEvent): EngineAction {
  if (e.type === 'backspace') return { type: 'backspace', event: e };
  const keyDef = buildCodeIndex(getLayout(layoutId)).get(e.code)!;
  return { type: 'key', keyId: keyDef.id, shifted: e.shifted, event: e };
}

function run(events: ReplayEvent[], layoutId = 'latin') {
  let state = createInitialState(layoutId);
  for (const e of events) {
    state = labReducer(state, actionOf(layoutId, e));
  }
  return state;
}

describe('重音组合', () => {
  it('尖重音 + a 组合成 á', () => {
    // 布局 A：Quote 默认就是 acute 重音
    const s = run([key('latin', 'Quote'), key('latin', 'KeyA')]);
    expect(s.doc.text).toBe('á');
    expect(s.pending).toBeNull();
    expect(s.notice?.type).toBe('compose');
  });

  it('重音 + 空格输出单独符号 ´', () => {
    const s = run([key('latin', 'Quote'), key('latin', 'Space')]);
    expect(s.doc.text).toBe('´');
    expect(s.notice?.type).toBe('standalone');
  });

  it('没有对应组合时按“先重音后字母”输出两个原符号', () => {
    // 布局 A：acute 不支持 s
    const s = run([key('latin', 'Quote'), key('latin', 'KeyS')]);
    expect(s.doc.text).toBe('´s');
    expect(s.notice?.type).toBe('no-combo');
    expect(s.notice?.emitted).toBe('´s');
  });

  it('波浪重音支持 ñ，且换挡后输出大写组合', () => {
    // 布局 A：Backquote 默认 tilde；换挡按 n 得 Ñ
    const s = run([key('latin', 'Backquote'), key('latin', 'KeyN', true)]);
    expect(s.doc.text).toBe('Ñ');
  });

  it('组合没打完时退格只取消重音，不动正文', () => {
    let s = run([key('latin', 'KeyA')]);
    expect(s.doc.text).toBe('a');
    s = labReducer(s, actionOf('latin', key('latin', 'Quote')));
    expect(s.pending).not.toBeNull();
    s = labReducer(s, actionOf('latin', backspace()));
    expect(s.pending).toBeNull();
    expect(s.doc.text).toBe('a');
    expect(s.notice?.type).toBe('backspace-cancel');
  });

  it('连续两个重音：旧重音先落地再等待新重音', () => {
    const s = run([key('latin', 'Quote'), key('latin', 'Backquote')]);
    expect(s.doc.text).toBe('´');
    expect(s.pending?.accent).toBe('tilde');
  });
});

describe('选区替换与撤销', () => {
  it('选中文字后输入会替换选区，撤销带回被替换文字和选区', () => {
    let s = createInitialState('latin');
    for (const code of ['KeyC', 'KeyA', 'KeyT'] as const) {
      s = labReducer(s, actionOf('latin', key('latin', code)));
    }
    expect(s.doc.text).toBe('cat');
    // 选中 "at"
    s = { ...s, doc: { ...s.doc, anchor: 1, focus: 3 } };
    s = labReducer(s, actionOf('latin', key('latin', 'Quote')));
    s = labReducer(s, actionOf('latin', key('latin', 'KeyO')));
    expect(s.doc.text).toBe('có');
    // 撤销：被替换的 "at" 和选区 [1,3) 一起回来
    s = labReducer(s, { type: 'undo' });
    s = labReducer(s, { type: 'undo' });
    expect(s.doc.text).toBe('cat');
    expect(s.doc.anchor).toBe(1);
    expect(s.doc.focus).toBe(3);
  });

  it('撤销等待中的重音能恢复 pending', () => {
    let s = run([key('latin', 'Quote')]);
    expect(s.pending).not.toBeNull();
    s = labReducer(s, { type: 'undo' });
    expect(s.pending).toBeNull();
    s = labReducer(s, { type: 'redo' });
    expect(s.pending?.accent).toBe('acute');
  });

  it('外部输入清空等待重音且不进重音规则，但仍可撤销', () => {
    let s = run([key('latin', 'Quote')]);
    expect(s.pending).not.toBeNull();
    s = labReducer(s, {
      type: 'external',
      text: '你好',
      anchor: 2,
      focus: 2,
      message: '中文输入法上屏：你好',
    });
    expect(s.pending).toBeNull();
    expect(s.doc.text).toBe('你好');
    // 外部输入不入回放序列
    expect(s.notice?.replayable).toBe(false);
    // 但保留撤销能力：撤一次回到外部输入之前（空文档、无 pending）
    s = labReducer(s, { type: 'undo' });
    expect(s.doc.text).toBe('');
    expect(s.pending?.accent).toBe('acute');
  });
});

describe('布局切换', () => {
  it('有未落地重音时必须选择落地或丢弃，且不会带到新布局', () => {
    let s = run([key('latin', 'Quote')]);
    expect(() =>
      labReducer(s, { type: 'switch-layout', layoutId: 'custom', flush: null }),
    ).toThrow();
    s = labReducer(s, { type: 'switch-layout', layoutId: 'custom', flush: 'discard' });
    expect(s.layoutId).toBe('custom');
    expect(s.pending).toBeNull();
    expect(s.doc.text).toBe('');
  });

  it('选择落地时重音作为单独符号写入正文', () => {
    let s = run([key('latin', 'Quote')]);
    s = labReducer(s, {
      type: 'switch-layout',
      layoutId: 'custom',
      flush: 'standalone',
    });
    expect(s.doc.text).toBe('´');
    expect(s.pending).toBeNull();
  });
});

describe('跨布局回放', () => {
  // 同一串实体键：Backslash（B 布局是 acute 重音）、KeyA、Backslash、KeyS
  const events = [
    key('custom', 'Backslash'),
    key('custom', 'KeyA'),
    key('custom', 'Backslash'),
    key('custom', 'KeyS'),
  ];

  it('布局 B：á 组合成功，´s 失败按原符号输出', () => {
    const replay = buildReplay(events, 'custom');
    expect(replay.steps.at(-1)?.after.doc.text).toBe('á´s');
  });

  it('布局 A：Backslash 是普通反斜杠，同一序列结果完全不同', () => {
    const replay = buildReplay(events, 'latin');
    expect(replay.steps.at(-1)?.after.doc.text).toBe('\\a\\s');
    // 全程没有等待中的重音
    expect(replay.steps.every((step) => step.after.pending === null)).toBe(true);
  });

  it('每一步都带 before/after 文字、光标和等待状态', () => {
    const replay = buildReplay([key('custom', 'Backslash'), key('custom', 'KeyA')], 'custom');
    expect(replay.steps[0].before.pending).toBeNull();
    expect(replay.steps[0].after.pending?.accent).toBe('acute');
    expect(replay.steps[1].before.pending?.accent).toBe('acute');
    expect(replay.steps[1].after.doc.text).toBe('á');
  });

  it('退格取消也能逐格回放', () => {
    const replay = buildReplay(
      [key('latin', 'Quote'), backspace(), key('latin', 'KeyA')],
      'latin',
    );
    expect(replay.steps[1].after.pending).toBeNull();
    expect(replay.steps.at(-1)?.after.doc.text).toBe('a');
  });
});
