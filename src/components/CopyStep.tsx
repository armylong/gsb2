import { useMemo } from 'react';
import { encode, flipWord, layout, type Bit, type SchemeId } from '../lib/hamming';
import { BitCell, BitRow, type CellMark } from './Bits';

interface CopyStepProps {
  scheme: SchemeId;
  data: Bit[];
  flipped: number[];
  confirmed: boolean;
  onFlipToggle: (pos: number) => void;
  onConfirm: () => void;
}

const MAX_FLIPS = 2;

/** 抄写步骤专用：每个位块（数据位与校验位）都可点击翻转，达到上限后未选中的禁用 */
function CopyBitRow({
  word,
  scheme,
  marks,
  atLimit,
  onToggle,
}: {
  word: Bit[];
  scheme: SchemeId;
  marks: Map<number, CellMark>;
  atLimit: boolean;
  onToggle: (pos: number) => void;
}) {
  return (
    <div className="bitrow">
      {layout(scheme).map((info) => {
        const selected = marks.get(info.pos) === 'flipped';
        return (
          <BitCell
            key={info.pos}
            info={info}
            value={word[info.pos] as Bit}
            mark={marks.get(info.pos) ?? 'none'}
            clickable={selected || !atLimit}
            active={selected}
            onClick={() => onToggle(info.pos)}
          />
        );
      })}
    </div>
  );
}

const PRESETS: { name: string; positions: number[]; needSecded?: boolean }[] = [
  { name: '一位错：翻一个数据位（位置 5）', positions: [5] },
  { name: '一位错：翻一个校验位（位置 2）', positions: [2] },
  { name: '两位错：位置 3 和 5', positions: [3, 5] },
  { name: '总校验位 P0 自己变了（位置 8）', positions: [8], needSecded: true },
];

export function CopyStep({ scheme, data, flipped, confirmed, onFlipToggle, onConfirm }: CopyStepProps) {
  const word = useMemo(() => encode(scheme, data), [scheme, data]);
  const received = useMemo(() => flipWord(word, flipped), [word, flipped]);
  const positions = layout(scheme).map((p) => p.pos);

  const marks = new Map<number, CellMark>();
  for (const p of flipped) marks.set(p, 'flipped');

  const atLimit = flipped.length >= MAX_FLIPS;

  return (
    <section className="step-panel">
      <p className="hint">
        模拟手工抄写：先在下面<strong>选择想改掉哪一到两位</strong>（再点一次取消），然后点“确认抄写结果”。
        确认前不会给出检查结论——先让学生猜一猜会发生什么。
      </p>

      <div className="copy-row-block">
        <div className="row-caption">原码字（编码产出）</div>
        <BitRow scheme={scheme} word={word} />
      </div>

      <div className="copy-row-block">
        <div className="row-caption">抄写后的码字（直接点位块或用下方按钮翻转，最多 {MAX_FLIPS} 位）</div>
        <CopyBitRow
          word={received}
          scheme={scheme}
          marks={marks}
          atLimit={atLimit}
          onToggle={onFlipToggle}
        />
        <div className="flip-picker" role="group" aria-label="选择翻转位置">
          {positions.map((p) => {
            const on = flipped.includes(p);
            const disabled = !on && atLimit;
            return (
              <button
                key={p}
                type="button"
                className={`chip ${on ? 'chip-on' : ''} ${disabled ? 'chip-disabled' : ''}`}
                disabled={disabled}
                onClick={() => onFlipToggle(p)}
                aria-pressed={on}
              >
                位置 {p}
              </button>
            );
          })}
        </div>
      </div>

      <div className="presets">
        <span className="field-label">快速样例：</span>
        {PRESETS.filter((p) => !p.needSecded || scheme === 'secded84').map((p) => (
          <button
            key={p.name}
            type="button"
            className="preset-btn"
            onClick={() => {
              // 直接替换为预设：通过两次回调模拟清空再设置
              for (const old of flipped) onFlipToggle(old);
              for (const pos of p.positions) onFlipToggle(pos);
            }}
          >
            {p.name}
          </button>
        ))}
      </div>

      <div className="copy-confirm">
        <div className="flip-summary">
          {flipped.length === 0
            ? '尚未选择翻转位（也可以原样抄写、零错误进入下一步）'
            : `已选择翻转位置：${[...flipped].sort((a, b) => a - b).join('、')}（共 ${flipped.length} 位）`}
        </div>
        <button type="button" className="primary-btn" disabled={confirmed} onClick={onConfirm}>
          {confirmed ? '抄写结果已确认 ✓' : '确认抄写结果'}
        </button>
        {confirmed && (
          <p className="hint">
            想改一位？回到本栏重新选择即可，后面的检查与读取结论会自动按新选择刷新。
          </p>
        )}
      </div>
    </section>
  );
}
