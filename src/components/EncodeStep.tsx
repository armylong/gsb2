import { useMemo, useState } from 'react';
import {
  encode,
  layout,
  orderedBits,
  PARITY_GROUPS,
  type Bit,
  type SchemeId,
} from '../lib/hamming';
import { BitRow, type CellMark } from './Bits';

interface EncodeStepProps {
  scheme: SchemeId;
  data: Bit[];
  onDataChange: (data: Bit[]) => void;
}

export function EncodeStep({ scheme, data, onDataChange }: EncodeStepProps) {
  const [selected, setSelected] = useState<number | null>(null);
  const word = useMemo(() => encode(scheme, data), [scheme, data]);

  // 切换方案后选中的校验位可能不存在，回退到第一个
  const selectable = layout(scheme).filter((p) => p.role !== 'data');
  const active = selected !== null && selectable.some((p) => p.pos === selected) ? selected : selectable[0].pos;

  const marks = new Map<number, CellMark>();
  let detail: { covered: number[]; expr: string; value: Bit; isOverall: boolean } | null = null;

  const activeInfo = layout(scheme).find((p) => p.pos === active)!;
  if (activeInfo.role === 'overall') {
    const covered = [1, 2, 3, 4, 5, 6, 7, 8];
    covered.forEach((p) => marks.set(p, 'covered'));
    const parity = covered.slice(0, 7).reduce<Bit>((a, p) => (a ^ word[p]) as Bit, 0);
    detail = {
      covered,
      expr: `P0 = ${covered.slice(0, 7).map((p) => `b${p}`).join(' XOR ')} = ${covered
        .slice(0, 7)
        .map((p) => word[p])
        .join(' ⊕ ')} = ${parity}`,
      value: word[8] as Bit,
      isOverall: true,
    };
  } else {
    const group = PARITY_GROUPS[active];
    group.forEach((p) => marks.set(p, 'covered'));
    const others = group.filter((p) => p !== active);
    const parity = others.reduce<Bit>((a, p) => (a ^ word[p]) as Bit, 0);
    detail = {
      covered: group,
      expr: `P${active} = ${others.map((p) => `b${p}`).join(' XOR ')} = ${others
        .map((p) => word[p])
        .join(' ⊕ ')} = ${parity}`,
      value: word[active] as Bit,
      isOverall: false,
    };
  }

  return (
    <section className="step-panel">
      <div className="data-input" role="group" aria-label="输入 4 位数据">
        <span className="field-label">输入 4 位数据 D1 D2 D3 D4：</span>
        {data.map((b, i) => (
          <button
            key={i}
            type="button"
            className={`data-toggle bit-${b}`}
            onClick={() => {
              const next = data.slice();
              next[i] = (b ^ 1) as Bit;
              onDataChange(next);
            }}
            aria-label={`数据位 D${i + 1}，当前为 ${b}，点击翻转`}
          >
            <span className="data-toggle-name">D{i + 1}</span>
            <span className="data-toggle-value">{b}</span>
          </button>
        ))}
      </div>

      <p className="hint">
        规则：位置从 1 编号，<strong>2 的幂次位置（1、2、4{scheme === 'secded84' ? '、8' : ''}）放校验位</strong>
        ，其余位置按顺序填 4 位数据。点任意校验位，可看它覆盖哪些位、这一步的奇偶怎么算。
      </p>

      <BitRow
        scheme={scheme}
        word={word}
        marks={marks}
        clickableParity
        activeParity={active}
        onParityClick={(p) => setSelected(p)}
      />

      <div className="parity-detail" aria-live="polite">
        <h4>
          {activeInfo.role === 'overall' ? '总校验位 P0（位置 8）' : `校验位 P${active}（位置 ${active}）`}
          的这一步
        </h4>
        <p>
          覆盖位置：<strong>{detail.covered.join('、')}</strong>
          （位置编号写成二进制，第 {activeInfo.role === 'overall' ? '0' : Math.log2(active) + 1}
          {activeInfo.role === 'overall' ? '' : ' 位'}为 1 的位都在这一组）
        </p>
        <p className="formula">{detail.expr}</p>
        <p className="hint">
          {detail.isOverall
            ? '总校验位让全部 8 位的 1 的个数为偶数（偶校验）。它不参与定位，只负责回答“到底错了几位”。'
            : `偶校验：让这一组 1 的个数为偶数，所以 P${active} 取其余各位的异或，结果 = ${detail.value}。`}
        </p>
      </div>

      <div className="encoded-summary">
        排好的完整码字（按位置 1→{scheme === 'secded84' ? 8 : 7}）：
        <code>{orderedBits(word, scheme).join(' ')}</code>
      </div>
    </section>
  );
}
