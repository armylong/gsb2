import { useMemo, useState } from 'react';
import {
  analyze,
  encode,
  flipWord,
  VERDICT_META,
  type Bit,
  type SchemeId,
} from '../lib/hamming';
import { BitRow, type CellMark } from './Bits';

interface CheckStepProps {
  scheme: SchemeId;
  data: Bit[];
  flipped: number[];
}

export function CheckStep({ scheme, data, flipped }: CheckStepProps) {
  const result = useMemo(() => analyze(scheme, data, flipped), [scheme, data, flipped]);
  const received = useMemo(() => flipWord(encode(scheme, data), flipped), [scheme, data, flipped]);
  const [openCheck, setOpenCheck] = useState<number | null>(null);

  const marks = new Map<number, CellMark>();
  for (const p of flipped) marks.set(p, 'flipped');
  if (result.kind === 'correctable' && result.correctAt !== null) {
    marks.set(result.correctAt, 'syndrome');
  }

  const shownCheck = openCheck ?? result.checks[0].parityPos;
  const current = result.checks.find((c) => c.parityPos === shownCheck)!;
  const coveredMarks = new Map(marks);
  current.covered.forEach((p) => {
    if (!coveredMarks.has(p)) coveredMarks.set(p, 'covered');
  });

  const meta = VERDICT_META[result.kind];

  return (
    <section className="step-panel">
      <div className={`verdict-banner tone-${meta.tone}`} role="status">
        <span className="verdict-kind">{meta.title}</span>
        <span className="verdict-text">{result.verdict}</span>
      </div>

      <div className="copy-row-block">
        <div className="row-caption">收到的码字（红框 = 实际翻转位；黄底 = 症候指向位）</div>
        <BitRow scheme={scheme} word={received} marks={coveredMarks} />
      </div>

      <h4>逐项检查（点击展开每一步参与的位）</h4>
      <div className="check-list">
        {result.checks.map((c) => (
          <button
            key={c.parityPos}
            type="button"
            className={`check-card ${c.pass ? 'check-pass' : 'check-fail'} ${shownCheck === c.parityPos ? 'check-open' : ''}`}
            onClick={() => setOpenCheck(c.parityPos)}
            aria-pressed={shownCheck === c.parityPos}
          >
            <span className="check-name">{c.label}</span>
            <span className="check-status">{c.pass ? '通过 ✓' : '没过 ✗'}</span>
            <span className="check-syndrome">症候位 = {c.syndrome}</span>
          </button>
        ))}
      </div>

      <div className="parity-detail" aria-live="polite">
        <h4>
          {current.label} 这一步：覆盖位置 {current.covered.join('、')}
        </h4>
        <p className="formula">
          {current.covered.map((p) => received[p]).join(' ⊕ ')} ={' '}
          {current.covered.reduce<Bit>((a, p) => (a ^ received[p]) as Bit, 0)}
          {current.pass ? '（= 0，偶校验通过）' : '（= 1，1 的个数变成奇数，没过）'}
        </p>
      </div>

      <div className="syndrome-box">
        <p>
          <strong>症候怎么定位：</strong>把没过的分组检查编号相加（P4=4、P2=2、P1=1），得到的数就是出错位置。
        </p>
        <p className="formula">
          症候 ={' '}
          {result.checks
            .filter((c) => !c.isOverall)
            .map((c) => `${c.label}:${c.syndrome}`)
            .join('，')}{' '}
          → 指向位置 <strong>{result.syndromePos}</strong>
        </p>
        {result.overallPass !== null && (
          <p>
            <strong>总校验 P0：</strong>
            {result.overallPass ? '通过（全部 8 位仍是偶数个 1）' : '没过（全部 8 位有奇数个 1）'}
          </p>
        )}
      </div>

      <ol className="reasoning">
        {result.reasoning.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ol>

      {result.kind === 'beyond' && (
        <p className="beyond-note">
          这就是“超出保证”的样子：检查本身照常工作、也给出了一个位置，但那个位置是无辜的。
          切到上方“加总校验位”的方案，用同样的错误位再走一遍，看 P0 如何拦住它。
        </p>
      )}
    </section>
  );
}
