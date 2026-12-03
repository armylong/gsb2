import type { CallNumber, PartialCallNumber } from '../model/types';

const SEG_CLASS = 'seg-class';
const SEG_AREA = 'seg-area';
const SEG_SUB = 'seg-sub';
const SEG_VOL = 'seg-volume';

/** 完整编号分段着色：类目 / 整数区 / 细分 / 册号 各一段颜色 */
export function CallNumberView({ call }: { call: CallNumber }) {
  return (
    <span className="call-number" aria-label={`编号 ${call.cls} ${call.area}`}>
      <span className={SEG_CLASS}>{call.cls}</span>{' '}
      <span className={SEG_AREA}>{call.area}</span>
      {call.subs.map((n, i) => (
        <span key={i}>
          {' '}
          <span className={SEG_SUB}>
            .{n}
            <sup className="seg-idx">{i + 1}</sup>
          </span>
        </span>
      ))}
      {call.volume !== null && (
        <>
          {' '}
          <span className={SEG_VOL}>/{call.volume}</span>
        </>
      )}
    </span>
  );
}

/** 部分编号：看不清的段显式打码，而不是悄悄省略 */
export function PartialCallNumberView({ partial }: { partial: PartialCallNumber }) {
  return (
    <span className="call-number">
      <span className={SEG_CLASS}>{partial.cls ?? '?'}</span>{' '}
      <span className={SEG_AREA}>{partial.area ?? '*'}</span>
      {partial.subs.map((tok, i) => (
        <span key={i}>
          {' '}
          <span className={tok === null ? 'seg-unknown' : SEG_SUB}>
            .{tok ?? '?'}
            <sup className="seg-idx">{i + 1}</sup>
          </span>
        </span>
      ))}
      {partial.volumeAbsent ? (
        <>
          {' '}
          <span className={SEG_VOL}>（明确无册号）</span>
        </>
      ) : partial.volume !== null ? (
        <>
          {' '}
          <span className={SEG_VOL}>/{partial.volume}</span>
        </>
      ) : null}
    </span>
  );
}

export function SegmentLegend() {
  return (
    <div className="segment-legend">
      <span>
        <i className={`dot ${SEG_CLASS}`} /> 字母类目
      </span>
      <span>
        <i className={`dot ${SEG_AREA}`} /> 整数区（比数值）
      </span>
      <span>
        <i className={`dot ${SEG_SUB}`} /> 逐位细分（比数值）
      </span>
      <span>
        <i className={`dot ${SEG_VOL}`} /> 册号
      </span>
      <span>
        <i className="dot seg-unknown" /> 看不清
      </span>
    </div>
  );
}
