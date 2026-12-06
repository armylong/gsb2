import { useMemo } from 'react';
import {
  analyze,
  encode,
  extractData,
  flipWord,
  layout,
  orderedBits,
  VERDICT_META,
  type Bit,
  type SchemeId,
} from '../lib/hamming';
import { BitRow, type CellMark } from './Bits';

interface ReadStepProps {
  scheme: SchemeId;
  data: Bit[];
  flipped: number[];
}

function DataNibble({ bits, tone }: { bits: Bit[]; tone?: 'good' | 'bad' | 'muted' }) {
  return (
    <span className={`nibble ${tone ? `nibble-${tone}` : ''}`} aria-label={`读出的数据 ${bits.join('')}`}>
      {bits.join(' ')}
    </span>
  );
}

export function ReadStep({ scheme, data, flipped }: ReadStepProps) {
  const result = useMemo(() => analyze(scheme, data, flipped), [scheme, data, flipped]);
  const encoded = useMemo(() => encode(scheme, data), [scheme, data]);
  const received = useMemo(() => flipWord(encoded, flipped), [encoded, flipped]);
  const receivedData = extractData(received);
  const meta = VERDICT_META[result.kind];

  const correctedMarks = new Map<number, CellMark>();
  for (const p of flipped) correctedMarks.set(p, 'flipped');
  if (result.kind === 'correctable' && result.correctAt !== null) {
    correctedMarks.set(result.correctAt, 'corrected');
  }

  const dataPositions = layout(scheme).filter((p) => p.dataIndex !== null).map((p) => p.pos);

  return (
    <section className="step-panel">
      <div className={`verdict-banner tone-${meta.tone}`} role="status">
        <span className="verdict-kind">{meta.title}</span>
      </div>

      <div className="compare-table" role="table" aria-label="前后对照">
        <div className="compare-row" role="row">
          <span className="compare-label">原始输入 D1–D4</span>
          <DataNibble bits={data} tone="good" />
        </div>
        <div className="compare-row" role="row">
          <span className="compare-label">编码出的码字</span>
          <code>{orderedBits(encoded, scheme).join(' ')}</code>
        </div>
        <div className="compare-row" role="row">
          <span className="compare-label">抄写后收到的码字</span>
          <code>{orderedBits(received, scheme).join(' ')}</code>
        </div>
        <div className="compare-row" role="row">
          <span className="compare-label">
            直接从收到的码字取数据位（位置 {dataPositions.join('、')}）
          </span>
          <DataNibble bits={receivedData} tone={receivedData.join('') === data.join('') ? 'muted' : 'bad'} />
        </div>

        {result.kind === 'correctable' && result.corrected && (
          <>
            <div className="compare-row" role="row">
              <span className="compare-label">翻转位置 {result.correctAt} 修正后的码字</span>
              <BitRow scheme={scheme} word={result.corrected} marks={correctedMarks} />
            </div>
            <div className="compare-row" role="row">
              <span className="compare-label">最终读出的数据</span>
              <DataNibble bits={result.readData!} tone="good" />
              <span className="match-tag">与原始输入一致 ✓</span>
            </div>
          </>
        )}

        {result.kind === 'clean' && (
          <div className="compare-row" role="row">
            <span className="compare-label">最终读出的数据</span>
            <DataNibble bits={data} tone="good" />
            <span className="match-tag">无错，直接读取 ✓</span>
          </div>
        )}

        {result.kind === 'detectable' && (
          <div className="compare-row" role="row">
            <span className="compare-label">最终读出的数据</span>
            <span className="nibble nibble-muted">拒绝读取，请求重发</span>
            <span className="match-tag tag-warn">知道有错，但任何一位都可能是错的</span>
          </div>
        )}

        {result.kind === 'beyond' && result.corrected && (
          <>
            <div className="compare-row" role="row">
              <span className="compare-label">
                若轻信症候、翻转位置 {result.syndromePos} 后得到的码字
              </span>
              <BitRow scheme={scheme} word={result.corrected} marks={correctedMarks} />
            </div>
            <div className="compare-row" role="row">
              <span className="compare-label">这样“修正”后读出的数据</span>
              <DataNibble bits={result.readData!} tone="bad" />
              <span className="match-tag tag-bad">与原始输入 {data.join(' ')} 不一致 ✗</span>
            </div>
          </>
        )}
      </div>

      <div className="guarantee-box">
        <h4>本方案的保证边界</h4>
        <ul>
          <li>
            <strong>0 位错：</strong>全部检查通过，原样读取。
          </li>
          <li>
            <strong>1 位错：</strong>症候唯一指向出错位置，可自动修正，数据无损。
          </li>
          {scheme === 'secded84' ? (
            <li>
              <strong>2 位错：</strong>总校验 P0 与分组检查互相矛盾 → 明确报告“有错但无法定位”，拒绝猜测。
            </li>
          ) : (
            <li>
              <strong>2 位错：</strong>没有总校验位，两位错会伪装成指向第三位的一位错，无法发现——这超出 (7,4) 的保证。
            </li>
          )}
          <li>
            <strong>3 位及以上：</strong>两套方案都不再作任何承诺，课堂上不讨论。
          </li>
        </ul>
      </div>
    </section>
  );
}
