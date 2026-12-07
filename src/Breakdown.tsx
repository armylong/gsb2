import {
  MicSpec, alignedDiv, divH, finalOf, fmtH, fmtSignedH, rawOf, sleeveOf, zeroErrorH,
} from './model';

/** 把一次读数"从刻线得到的每一部分"逐条列出（小结/反馈共用） */
export default function Breakdown({
  spec, posH, zr, trueH,
}: {
  spec: MicSpec;
  posH: number;
  zr: number;
  trueH?: number;
}) {
  const s = sleeveOf(posH);
  const r = alignedDiv(spec, posH, zr);
  const dH = divH(spec);
  const e = zeroErrorH(spec, zr);
  const raw = rawOf(spec, posH, zr);
  const fin = finalOf(spec, posH, zr);
  const mmH = Math.floor(s / 100) * 100;
  const half = s % 100 === 50;

  return (
    <ol className="breakdown">
      <li>
        固定尺：最后露出的整毫米刻线 {fmtH(mmH)} mm，半毫米刻线{half ? '已露出' : '未露出'}
        → <b>{fmtH(s)} mm</b>
      </li>
      <li>
        转筒：第 {r} 条刻线对齐基线，{r} × {fmtH(dH)} mm = <b>{fmtH(r * dH)} mm</b>
      </li>
      <li>
        原始读数 = {fmtH(s)} + {fmtH(r * dH)} = <b>{fmtH(raw)} mm</b>
      </li>
      <li>
        零点：合拢时第 {zr} 条刻线对齐基线 →{' '}
        {e === 0 ? '无零偏' : e > 0 ? `正偏 ${fmtH(e)} mm` : `负偏 ${fmtH(-e)} mm`}
      </li>
      <li>
        零点修正：{fmtH(raw)} − ({fmtSignedH(e)}) = <b>{fmtH(fin)} mm</b>
      </li>
      {trueH !== undefined && (
        <li>
          样品真实尺寸 {fmtH(trueH)} mm
          {trueH !== posH &&
            `（该尺分度值 ${fmtH(dH)} mm，读不到这一位，主轴按读数精度停在最近一格 ${fmtH(posH)} mm）`}
        </li>
      )}
    </ol>
  );
}
