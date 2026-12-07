import { useState } from 'react';
import {
  MICS, MAXH, divH, fmtH, micById, mod, sleeveOf, specLine,
} from '../model';
import MicrometerView from '../MicrometerView';

/** 认识刻度：自由转动转筒，看固定尺露出与对线 */
export default function ExploreTab() {
  const [micId, setMicId] = useState('A');
  const [k, setK] = useState(0); // 距合拢的总格数
  const spec = micById(micId);
  const dH = divH(spec);
  const maxK = Math.round(MAXH / dH);
  const kk = Math.min(k, maxK);
  const posH = kk * dH;
  const s = sleeveOf(posH);
  const r = mod(kk, spec.divisions);
  const mmH = Math.floor(s / 100) * 100;
  const half = s % 100 === 50;

  const clamp = (v: number) => Math.min(maxK, Math.max(0, v));

  return (
    <section>
      <div className="row">
        <label>
          用尺{' '}
          <select value={micId} onChange={(e) => { setMicId(e.target.value); setK(0); }}>
            {MICS.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <span className="spec">{specLine(spec)}</span>
      </div>

      <MicrometerView spec={spec} posH={posH} rotation={kk} interactive onChangeK={setK} />

      <div className="row">
        <button onClick={() => setK(clamp(kk - spec.divisions))}>−1 圈</button>
        <button onClick={() => setK(clamp(kk - 1))}>−1 格</button>
        <button onClick={() => setK(clamp(kk + 1))}>+1 格</button>
        <button onClick={() => setK(clamp(kk + spec.divisions))}>+1 圈</button>
        <span className="hint">也可以直接上下拖动转筒；点中图后按 ← → ↑ ↓ 每次拨 1 格，Shift+方向键拨一整圈。</span>
      </div>

      <div className="panel">
        <p>
          固定尺露出到 <b>{fmtH(s)} mm</b>
          （整毫米刻线 {fmtH(mmH)} mm，半毫米刻线{half ? '已露出' : '未露出'}）；
          转筒第 <b>{r}</b> 格对齐基线，{r} × {fmtH(dH)} mm = {fmtH(r * dH)} mm。
        </p>
        <p className="big">读数 = {fmtH(s)} + {fmtH(r * dH)} = <b>{fmtH(posH)} mm</b></p>
        {half && r <= 2 && (
          <p className="warn">刚转过整圈：半毫米刻线已经露出，固定尺要算上 0.5 mm。</p>
        )}
        {r >= spec.divisions - 2 && (
          <p className="warn">接近整圈：下一条半毫米刻线还没有露出，不要提前多读 0.5 mm。</p>
        )}
        <p className="hint">此处假设零点无偏差（零点读数 0 格）。转一整圈 = {fmtH(spec.pitchH)} mm = {spec.divisions} 格。</p>
      </div>
    </section>
  );
}
