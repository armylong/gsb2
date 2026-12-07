import { useState } from 'react';
import { MICS, ZeroSession, fmtH, micById, signedZeroDiv, specLine, zeroErrorH, divH } from '../model';
import MicrometerView from '../MicrometerView';

interface Props {
  zeros: Record<string, ZeroSession>;
  recalibrate: (micId: string) => void;
}

/** 合拢校零：读零点，判断正偏/负偏落在哪条刻线上 */
export default function ZeroTab({ zeros, recalibrate }: Props) {
  const [micId, setMicId] = useState('A');
  const [input, setInput] = useState('');
  const [ok, setOk] = useState<boolean | null>(null);
  const [showExplain, setShowExplain] = useState(false);

  const spec = micById(micId);
  const zs = zeros[micId];
  const e = zeroErrorH(spec, zs.zr);
  const ez = signedZeroDiv(spec, zs.zr);

  const check = () => {
    const v = parseInt(input, 10);
    if (isNaN(v)) return;
    const good = v === zs.zr;
    setOk(good);
    if (good) setShowExplain(true);
  };

  const reset = () => {
    setInput('');
    setOk(null);
    setShowExplain(false);
  };

  return (
    <section>
      <div className="row">
        <label>
          用尺{' '}
          <select value={micId} onChange={(e) => { setMicId(e.target.value); reset(); }}>
            {MICS.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <span className="spec">{specLine(spec)}</span>
        <button onClick={() => { recalibrate(micId); reset(); }}>重新校零（产生新零偏）</button>
      </div>

      <p>两测量面已合拢。看转筒上哪条刻线与读数基线对齐，读出零点读数。</p>
      <MicrometerView spec={spec} posH={0} rotation={zs.zr} />

      <div className="row">
        <label>
          零点读数（格）{' '}
          <input
            type="number" min={0} max={spec.divisions - 1} value={input}
            onChange={(e) => { setInput(e.target.value); setOk(null); }}
            style={{ width: 90 }}
          />
        </label>
        <button onClick={check}>检查</button>
        {ok === true && <span className="ok">✓ 读对了</span>}
        {ok === false && <span className="bad">✗ 不对，看基线（红色虚线）对准转筒哪条刻线</span>}
        <button className="link" onClick={() => setShowExplain((v) => !v)}>
          {showExplain ? '收起说明' : '查看说明'}
        </button>
      </div>

      {showExplain && (
        <div className="panel">
          {e === 0 ? (
            <p>第 0 条刻线正好对齐基线：<b>无零偏</b>，测量时不需要修正。</p>
          ) : e > 0 ? (
            <p>
              与基线对齐的是第 <b>{zs.zr}</b> 条刻线，零刻线已转过基线 {ez} 格：
              <b>正偏 {fmtH(e)} mm</b>（每格 {fmtH(divH(spec))} mm）。
              测量读数会偏大，修正值 = −{fmtH(e)} mm，即最终读数 = 原始读数 − {fmtH(e)} mm。
            </p>
          ) : (
            <p>
              与基线对齐的是第 <b>{zs.zr}</b> 条刻线，零刻线还差 {-ez} 格才到基线：
              <b>负偏 {fmtH(-e)} mm</b>（记作 −{fmtH(-e)} mm）。
              测量读数会偏小，修正值 = +{fmtH(-e)} mm，即最终读数 = 原始读数 + {fmtH(-e)} mm。
            </p>
          )}
          <p className="hint">
            本次校零编号 #{zs.id}（{zs.source}，{new Date(zs.ts).toLocaleString()}）。
            重新校零后旧测量记录仍按当时的零点判断，不会跟着新零偏改。
          </p>
        </div>
      )}
    </section>
  );
}
