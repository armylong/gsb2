import { useState } from 'react';
import {
  Attempt, MICS, QUESTIONS, ZeroSession, divH, fmtH, micById, quantize, specLine,
} from '../model';
import MicrometerView from '../MicrometerView';
import Breakdown from '../Breakdown';

interface Props {
  zeros: Record<string, ZeroSession>;
  attempts: Attempt[];
}

/** 双尺对照：同一件样品，两把尺各夹一次，对照读数 */
export default function CompareTab({ zeros, attempts }: Props) {
  const [trueH, setTrueH] = useState(731);
  const [custom, setCustom] = useState('7.31');

  const related = attempts
    .filter((a) => a.trueH === trueH)
    .sort((a, b) => b.ts - a.ts);

  return (
    <section>
      <div className="row">
        <label>
          样品{' '}
          <select
            value={QUESTIONS.some((q) => q.trueH === trueH) ? String(trueH) : 'custom'}
            onChange={(e) => {
              if (e.target.value !== 'custom') setTrueH(Number(e.target.value));
            }}
          >
            {QUESTIONS.map((q) => (
              <option key={q.id} value={q.trueH}>{q.label}（{fmtH(q.trueH)} mm）</option>
            ))}
            <option value="custom">自定义…</option>
          </select>
        </label>
        <label>
          真实尺寸（mm）{' '}
          <input
            type="text" value={custom} style={{ width: 90 }}
            onChange={(e) => {
              setCustom(e.target.value);
              const v = parseFloat(e.target.value);
              if (!isNaN(v)) {
                const h = Math.round(v * 100);
                if (h >= 0 && h <= 1000) setTrueH(h);
              }
            }}
          />
        </label>
        <span className="hint">同一件样品，两把尺的真实尺寸一致；读不到的细分值按各尺精度取舍。</span>
      </div>

      <div className="compare-grid">
        {MICS.map((m) => {
          const posH = quantize(m, trueH);
          const zs = zeros[m.id];
          const rotation = Math.round(posH / divH(m)) + zs.zr;
          return (
            <div key={m.id} className="panel">
              <p className="spec">{specLine(m)}</p>
              {posH !== trueH && (
                <p className="warn">
                  {fmtH(trueH)} mm 不在该尺刻格上：分度值 {fmtH(divH(m))} mm 读不到这一位，
                  主轴停在最近一格 {fmtH(posH)} mm。
                </p>
              )}
              <MicrometerView spec={m} posH={posH} rotation={rotation} showSample />
              <Breakdown spec={m} posH={posH} zr={zs.zr} trueH={trueH} />
            </div>
          );
        })}
      </div>

      {related.length > 0 && (
        <div className="panel">
          <h3>这件样品已提交的测量（各次保留当时的尺和零点）</h3>
          <table>
            <thead>
              <tr>
                <th>时间</th><th>用尺</th><th>零点（格）</th><th>原始读数</th><th>最终读数</th><th>结果</th>
              </tr>
            </thead>
            <tbody>
              {related.map((a) => {
                const spec = micById(a.micId);
                const rawH = a.cSleeveH + a.cThimble * divH(spec);
                const okAll =
                  a.sSleeveH === a.cSleeveH && a.sThimble === a.cThimble && a.sFinalH === a.cFinalH;
                return (
                  <tr key={a.id}>
                    <td>{new Date(a.ts).toLocaleString()}</td>
                    <td>{spec.name}</td>
                    <td>{a.zr}</td>
                    <td>{fmtH(rawH)} mm</td>
                    <td>{fmtH(a.sFinalH)} mm{okAll ? '' : `（应 ${fmtH(a.cFinalH)}）`}</td>
                    <td className={okAll ? 'ok' : 'bad'}>{okAll ? '✓ 全对' : '✗ 有错'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
