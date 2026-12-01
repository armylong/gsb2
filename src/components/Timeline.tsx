import { useMemo, useState } from 'react';
import type { ChronicleEvent, ChronicleState, EventAnalysis } from '../core/types';
import { civilToOrdinal, daysInMonth, formatOrdinalRange, ordinalToCivil, precisionOf } from '../core/dates';
import { clipToDomain, makeGeometry, type ViewDomain } from './calendar';

interface TimelineProps {
  state: ChronicleState;
  analysis: Record<string, EventAnalysis>;
  domain: ViewDomain;
  onOpenEvent: (eventId: string) => void;
  onOpenSource: (sourceId: string) => void;
  onToggleSelect: (eventId: string) => void;
  onZoomToMonth: (year: number, month: number) => void;
}

interface LaidOut {
  event: ChronicleEvent;
  node: EventAnalysis;
  low: number;
  high: number;
  lane: number;
  tightened: boolean;
}

const ROW_H = 30;
const BAR_H = 18;

export function Timeline(props: TimelineProps) {
  const { state, analysis, domain } = props;
  const [hover, setHover] = useState<string | null>(null);
  const width = 940;
  const geo = useMemo(() => makeGeometry(domain, width), [domain, width]);

  const { laid, undated, laneCount } = useMemo(() => {
    const rows: LaidOut[] = [];
    const undated: { event: ChronicleEvent; node: EventAnalysis }[] = [];

    for (const event of state.events) {
      const node = analysis[event.id];
      if (node.derivedLow === null && node.derivedHigh === null) {
        undated.push({ event, node });
        continue;
      }
      const clipped = clipToDomain(node.derivedLow, node.derivedHigh, domain);
      if (!clipped) continue;
      rows.push({
        event,
        node,
        low: clipped.low,
        high: clipped.high,
        lane: -1,
        tightened:
          node.derivedLow !== node.intrinsicLow || node.derivedHigh !== node.intrinsicHigh,
      });
    }

    // 贪心泳道：按起点排序，找第一个不与已放条相交的泳道
    rows.sort((a, b) => a.low - b.low || a.high - b.high);
    const laneEnds: number[] = [];
    for (const r of rows) {
      let lane = laneEnds.findIndex((end) => end < r.low);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(r.high);
      } else {
        laneEnds[lane] = r.high;
      }
      r.lane = lane;
    }
    return { laid: rows, undated, laneCount: Math.max(laneEnds.length, 1) };
  }, [state.events, analysis, domain]);

  const axisTicks = useMemo(() => {
    if (domain.mode === 'year') {
      return Array.from({ length: 12 }, (_, i) => {
        const m = i + 1;
        return { ord: civilToOrdinal(domain.year, m, 1), label: `${m}月` };
      });
    }
    const dim = daysInMonth(domain.year, domain.month!);
    return Array.from({ length: dim }, (_, i) => ({
      ord: civilToOrdinal(domain.year, domain.month!, i + 1),
      label: `${i + 1}`,
    }));
  }, [domain]);

  return (
    <div className="timeline">
      <div className="timeline-legend">
        <span className="legend-item"><i className="sw sw-exact" />确知日期（点）</span>
        <span className="legend-item"><i className="sw sw-range" />可能范围（条）</span>
        <span className="legend-item"><i className="sw sw-order" />仅知先后（空心条）</span>
        <span className="legend-item"><i className="sw sw-tight" />被关系收紧的部分</span>
        <span className="legend-item"><i className="sw sw-conflict" />矛盾</span>
      </div>

      <div className="timeline-scroll">
        <div className="timeline-inner" style={{ width }}>
          <div className="axis" style={{ paddingLeft: geo.padX, paddingRight: geo.padX }}>
            {axisTicks.map((t) => (
              <div
                key={t.label}
                className="tick"
                style={{ left: `${geo.xPct(t.ord)}%` }}
                onClick={() =>
                  domain.mode === 'year' &&
                  props.onZoomToMonth(domain.year, ordinalToCivil(t.ord).month)
                }
                title={domain.mode === 'year' ? `放大到 ${t.label}` : undefined}
              >
                {t.label}
              </div>
            ))}
          </div>

          <div
            className="track"
            style={{
              height: laneCount * ROW_H + 12,
              backgroundSize: `${geo.trackWidth / (domain.mode === 'year' ? 12 : 4)}px 100%`,
              backgroundPosition: `${geo.padX}px 0`,
            }}
          >
            {laid.map((r) => (
              <Bar
                key={r.event.id}
                row={r}
                geo={geo}
                domain={domain}
                selected={state.selectedIds.includes(r.event.id)}
                hovered={hover === r.event.id}
                onHover={setHover}
                onOpen={() => props.onOpenEvent(r.event.id)}
                onToggleSelect={() => props.onToggleSelect(r.event.id)}
              />
            ))}
          </div>

          <div className="undated-lane">
            <div className="undated-title">
              年份无考 / 无法定位
              <small>（不钉到任何一天，点击查看关系链）</small>
            </div>
            <div className="undated-cards">
              {undated.map(({ event, node }) => (
                <button
                  key={event.id}
                  className={`undated-card${node.inCycle ? ' conflict' : ''}${
                    state.selectedIds.includes(event.id) ? ' selected' : ''
                  }`}
                  onClick={() => props.onOpenEvent(event.id)}
                  title={node.inCycle ? '该事件处于循环矛盾链' : '没有任何日期锚点'}
                >
                  {node.inCycle && <span className="conflict-dot" />}
                  {event.title}
                  <small>{event.dating.kind === 'order' ? '仅知先后' : '无锚点'}</small>
                </button>
              ))}
              {undated.length === 0 && <span className="muted">本视图无此类事件</span>}
            </div>
          </div>
        </div>
      </div>

      {hover && (
        <HoverCard
          event={state.events.find((e) => e.id === hover)!}
          node={analysis[hover]}
          onOpenSource={props.onOpenSource}
        />
      )}
    </div>
  );
}

interface BarProps {
  row: LaidOut;
  geo: ReturnType<typeof makeGeometry>;
  domain: ViewDomain;
  selected: boolean;
  hovered: boolean;
  onHover: (id: string | null) => void;
  onOpen: () => void;
  onToggleSelect: () => void;
}

function Bar({ row, geo, domain, selected, hovered, onHover, onOpen, onToggleSelect }: BarProps) {
  const { event, node, low, high, lane, tightened } = row;
  const spanDays = high - low;
  const top = 6 + lane * ROW_H;

  // 固有范围（资料原始说法）的浅色底衬：让人看见关系"吃掉"了多少余地
  const intrinsicClip = clipToDomain(node.intrinsicLow, node.intrinsicHigh, domain);
  const hasGhost =
    intrinsicClip !== null &&
    (intrinsicClip.low !== low || intrinsicClip.high !== high) &&
    event.dating.kind !== 'order';
  const ghostLeft = intrinsicClip ? geo.x(intrinsicClip.low) : 0;
  const ghostWidth = intrinsicClip
    ? Math.max(4, geo.x(intrinsicClip.high) - geo.x(intrinsicClip.low) + 2)
    : 0;

  const left = geo.x(low);
  const widthPx = Math.max(6, geo.x(high) - geo.x(low) + 2);

  const classes = [
    'bar',
    `bar-${event.dating.kind}`,
    node.inCycle || node.infeasible ? 'bar-conflict' : '',
    tightened ? 'bar-tightened' : '',
    selected ? 'bar-selected' : '',
    event.confirmed ? 'bar-confirmed' : '',
  ]
    .filter(Boolean)
    .join(' ');

  // 月视图下，年/月精度的事件不钉到某一天：整条覆盖精度区间并显式标注
  const precisionTag =
    event.dating.kind === 'exact'
      ? `精度：${precisionOf(event.dating.date) === 'day' ? '日' : precisionOf(event.dating.date) === 'month' ? '月' : '年'}`
      : event.dating.kind === 'range'
        ? `精度：${precisionOf(event.dating.start) === 'year' || precisionOf(event.dating.end) === 'year' ? '年' : '月'}`
        : '仅先后';

  return (
    <div className="bar-slot" style={{ top, height: BAR_H }}>
      {hasGhost && (
        <div
          className={`bar-ghost ghost-${event.dating.kind}`}
          style={{ left: ghostLeft, width: ghostWidth }}
          title="资料原始说法的范围（深色段为经先后关系收紧后的允许范围）"
        />
      )}
      <div
        className={classes}
        style={{ left, width: widthPx }}
        onMouseEnter={() => onHover(event.id)}
        onMouseLeave={() => onHover(null)}
        onClick={onOpen}
      >
        {event.dating.kind === 'exact' && spanDays === 0 && <span className="dot" />}
        <span className="bar-label">
          {event.title}
          {event.confirmed && <i className="confirm-mark" title="已手工确认">✔</i>}
        </span>
        {(hovered || widthPx > 110) && <span className="precision-tag">{precisionTag}</span>}
        {hovered && (
          <button
            className="mini-select"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect();
            }}
            title={selected ? '取消选中' : '选中（导出时保留）'}
          >
            {selected ? '☑' : '☐'}
          </button>
        )}
      </div>
    </div>
  );
}

function HoverCard({
  event,
  node,
  onOpenSource,
}: {
  event: ChronicleEvent;
  node: EventAnalysis;
  onOpenSource: (id: string) => void;
}) {
  return (
    <div className="hover-card">
      <strong>{event.title}</strong>
      <div>允许范围：{formatOrdinalRange(node.derivedLow, node.derivedHigh)}</div>
      {node.lowFromRelations.length + node.highFromRelations.length > 0 && (
        <div className="muted">
          收紧关系：{[...new Set([...node.lowFromRelations, ...node.highFromRelations])].length} 条
        </div>
      )}
      {node.inCycle && <div className="danger">⚠ 处于循环矛盾链</div>}
      {node.infeasible && <div className="danger">⚠ 允许范围上下界颠倒</div>}
      <div className="hover-sources">
        {event.sourceIds.map((id) => (
          <button key={id} className="link" onClick={() => onOpenSource(id)}>
            跳转资料 ↗
          </button>
        ))}
      </div>
    </div>
  );
}
