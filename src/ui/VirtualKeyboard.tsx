import type { LabController } from '../hooks/useLab.js';
import { getLayout, keyFace } from '../engine/layouts.js';
import type { KeyDef } from '../engine/types.js';

interface Props {
  lab: LabController;
}

function KeyCap({
  keyDef,
  shifted,
  waiting,
  flashing,
  onPress,
}: {
  keyDef: KeyDef;
  shifted: boolean;
  waiting: boolean;
  flashing: boolean;
  onPress: () => void;
}) {
  const output = shifted ? keyDef.shift : keyDef.base;
  const isDead = output.kind === 'dead';
  const classes = [
    'key',
    isDead ? 'key-dead' : '',
    output.kind === 'space' ? 'key-space' : '',
    waiting ? 'key-waiting' : '',
    flashing ? 'key-flash' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      className={classes}
      style={{ flexGrow: keyDef.width ?? 1, flexBasis: 0 }}
      onClick={onPress}
      title={keyDef.code ? `实体键 ${keyDef.code}` : '屏幕键'}
    >
      <span className="key-face">{keyFace(keyDef, shifted)}</span>
      <span className="key-sub">{keyDef.label}</span>
    </button>
  );
}

export function VirtualKeyboard({ lab }: Props) {
  const { state, stickyShift, flashCode, pressKey, pressBackspace, toggleStickyShift } = lab;
  const layout = getLayout(state.layoutId);
  const shifted = stickyShift;

  return (
    <div className="keyboard-wrap">
      <div className="keyboard-toolbar">
        <button
          type="button"
          className={`mod-key ${stickyShift ? 'mod-key-on' : ''}`}
          onClick={toggleStickyShift}
        >
          Shift 锁定{stickyShift ? ' · 开' : ' · 关'}
        </button>
        <button type="button" className="mod-key" onClick={pressBackspace}>
          退格 Backspace
        </button>
        <div className="pending-badge" data-empty={state.pending ? undefined : true}>
          {state.pending
            ? `等待中的重音：${state.pending.symbol}（来自 ${
                layout.rows
                  .flatMap((r) => r.keys)
                  .find((k) => k.id === state.pending!.keyId)?.label ?? '?'
              }${state.pending.shifted ? ' · 换挡' : ''}）`
            : '当前没有未落地的重音'}
        </div>
      </div>

      <div className="keyboard">
        {layout.rows.map((row, ri) => (
          <div className="keyboard-row" key={ri}>
            {row.keys.map((keyDef) => (
              <KeyCap
                key={keyDef.id}
                keyDef={keyDef}
                shifted={shifted}
                waiting={state.pending?.keyId === keyDef.id}
                flashing={flashCode !== null && keyDef.code === flashCode}
                onPress={() => {
                  if (keyDef.code) pressKey(keyDef.code, false);
                }}
              />
            ))}
          </div>
        ))}
      </div>

      <div className="keyboard-legend">
        <span><i className="dot dot-dead" /> 重音键（点一下进入等待）</span>
        <span><i className="dot dot-waiting" /> 等待中的重音所在键</span>
        <span>换挡后键面字符会整体切换，Shift 锁定用于鼠标点按；实体键盘直接按住 Shift 即可</span>
      </div>
    </div>
  );
}
