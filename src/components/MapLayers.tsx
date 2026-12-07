// 地图图层: 在样片坐标系中绘制 样片外框 / 格子状态与数字 / 网格线 / 格号表头 /
// 圆点与边界环 / 点编号。工作台(可缩放拖拽)与对比页两张小图共用本组件,
// 导出的 SVG 字符串(exportSvg.ts)与这里保持同一套几何与配色。

import type { MouseEvent as ReactMouseEvent } from 'react';
import type { CellKey, CountResult, Sample } from '../core/types';
import { cellCorners, localToSample } from '../core/geometry';
import { MAP_COLORS, heatStyle } from '../core/colors';

export interface MapLayersProps {
  sample: Sample;
  result: CountResult;
  heatMax?: number;
  /** 主工作台当前选中格。 */
  selectedKey?: CellKey | null;
  /** 对比页选中的格号(两张图高亮同一格号, 几何位置可不同)。 */
  highlightKey?: CellKey | null;
  selectedPointId?: string | null;
  focusPointId?: string | null;
  showAllIds?: boolean;
  showHeaders?: boolean;
  /** 是否绘制边界点的编号标签(缩略图可关)。 */
  showRingLabels?: boolean;
  idPrefix?: string;
  /** 格子可点击(对比页用)。 */
  onCellClick?: (key: CellKey) => void;
  /** 点可点击。 */
  onPointClick?: (id: string) => void;
  /** 给交互元素加 data 属性之外的指针事件透传(工作台拖拽用根委托, 一般不用)。 */
  cellCursor?: string;
}

function polygonPoints(corners: Array<{ x: number; y: number }>): string {
  return corners.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
}

export function MapLayers(props: MapLayersProps) {
  const {
    sample,
    result,
    heatMax = 0,
    selectedKey = null,
    highlightKey = null,
    selectedPointId = null,
    focusPointId = null,
    showAllIds = false,
    showHeaders = true,
    showRingLabels = true,
    idPrefix = 'm',
    onCellClick,
    onPointClick,
    cellCursor,
  } = props;

  const g = result.grid;
  const s = g.cell;
  const max = heatMax || Math.max(1, ...[...result.cells.values()].filter((c) => c.status === 'observed').map((c) => c.count));
  const hatchId = `${idPrefix}-hatch-ex`;
  const dotsId = `${idPrefix}-dots-out`;

  const ringOf = (a: CountResult['assignments'][number]): string | null => {
    if (a.dualBoundary) return MAP_COLORS.dualRing;
    if (a.boundary !== 'interior' && a.boundary !== 'outside-grid') return MAP_COLORS.boundaryRing;
    if (a.frameRelation === 'frame-line' || a.frameRelation === 'crosses-frame') return '#6250d6';
    return null;
  };

  return (
    <g>
      <defs>
        <pattern id={hatchId} patternUnits="userSpaceOnUse" width="11" height="11" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="11" stroke={MAP_COLORS.excludedHatch} strokeWidth="2.2" opacity="0.5" />
        </pattern>
        <pattern id={dotsId} patternUnits="userSpaceOnUse" width="13" height="13">
          <circle cx="3.2" cy="3.2" r="1.7" fill={MAP_COLORS.outDot} />
        </pattern>
      </defs>

      {/* 样片外框底 */}
      <rect
        x={sample.frame.x}
        y={sample.frame.y}
        width={sample.frame.w}
        height={sample.frame.h}
        rx="2"
        fill="#ffffff"
        stroke={MAP_COLORS.sampleFrame}
        strokeWidth="2.4"
      />
      <text
        x={sample.frame.x + 8}
        y={sample.frame.y - 8}
        fontSize="13"
        fontWeight="700"
        fill={MAP_COLORS.ink}
        stroke="#fcfcfb"
        strokeWidth="3"
        paintOrder="stroke"
      >
        样片外框
      </text>

      {/* 格子填充与数字 */}
      {[...result.cells.values()].map((c) => {
        const corners = cellCorners(g, c.col, c.row);
        const pts = polygonPoints(corners);
        const center = localToSample(g, (c.col + 0.5) * s, (c.row + 0.5) * s);
        const isSelected = selectedKey === c.key;
        const isHighlight = highlightKey === c.key;
        const clickable = Boolean(onCellClick);
        const clickProps = onCellClick
          ? {
              onClick: (e: ReactMouseEvent<SVGPolygonElement>) => {
                e.stopPropagation();
                onCellClick(c.key);
              },
            }
          : {};
        return (
          <g key={c.key} data-cell-key={c.key}>
            {c.status === 'excluded' && (
              <>
                <polygon points={pts} fill={MAP_COLORS.excludedFill} className={clickable ? 'cell-hit' : undefined}
                  style={{ cursor: cellCursor }} {...clickProps} data-cell-key={c.key} />
                <polygon points={pts} fill={`url(#${hatchId})`} pointerEvents="none" />
                <text x={center.x} y={center.y + Math.max(8, Math.min(15, s * 0.2)) * 0.35}
                  textAnchor="middle" fontSize={Math.max(8, Math.min(15, s * 0.2))} fontWeight="700"
                  fill={MAP_COLORS.excludedText} pointerEvents="none">
                  未观察
                </text>
              </>
            )}
            {c.status === 'out-of-range' && (
              <>
                <polygon points={pts} fill={MAP_COLORS.outFill} className={clickable ? 'cell-hit' : undefined}
                  style={{ cursor: cellCursor }} {...clickProps} data-cell-key={c.key} />
                <polygon points={pts} fill={`url(#${dotsId})`} pointerEvents="none" />
                {s >= 64 ? (
                  <text textAnchor="middle" fontSize={Math.max(7.5, Math.min(14, s * 0.18))} fontWeight="600"
                    fill={MAP_COLORS.outText} pointerEvents="none">
                    <tspan x={center.x} y={center.y - Math.max(7.5, Math.min(14, s * 0.18)) * 0.1}>超出</tspan>
                    <tspan x={center.x} y={center.y + Math.max(7.5, Math.min(14, s * 0.18)) * 1.15}>范围</tspan>
                  </text>
                ) : (
                  <text x={center.x} y={center.y + Math.max(7.5, Math.min(14, s * 0.18)) * 0.35}
                    textAnchor="middle" fontSize={Math.max(7.5, Math.min(14, s * 0.18))} fontWeight="600"
                    fill={MAP_COLORS.outText} pointerEvents="none">
                    超出范围
                  </text>
                )}
              </>
            )}
            {c.status === 'observed' && (
              <>
                {(() => {
                  const hs = heatStyle(c.count, max);
                  const fs = Math.max(9, Math.min(26, s * 0.32));
                  return (
                    <>
                      <polygon points={pts} fill={hs.fill} className={clickable ? 'cell-hit' : undefined}
                        style={{ cursor: cellCursor }} {...clickProps} data-cell-key={c.key} />
                      <text x={center.x} y={center.y + fs * 0.36} textAnchor="middle" fontSize={fs}
                        fontWeight="700" fill={hs.text} pointerEvents="none"
                        style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {c.count}
                      </text>
                    </>
                  );
                })()}
              </>
            )}
            {(isSelected || isHighlight) && (
              <polygon
                points={pts}
                fill={isSelected ? 'rgba(42,120,214,0.10)' : 'rgba(42,120,214,0.08)'}
                stroke={MAP_COLORS.select}
                strokeWidth={isSelected ? 3.2 : 2.6}
                pointerEvents="none"
              />
            )}
          </g>
        );
      })}

      {/* 网格线 */}
      {Array.from({ length: g.cols + 1 }, (_, k) => {
        const p1 = localToSample(g, k * s, 0);
        const p2 = localToSample(g, k * s, g.rows * s);
        const outer = k === 0 || k === g.cols;
        return (
          <line key={`v${k}`} x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y}
            stroke={outer ? MAP_COLORS.gridOuter : MAP_COLORS.gridInner}
            strokeWidth={outer ? 2.1 : 1} pointerEvents="none" />
        );
      })}
      {Array.from({ length: g.rows + 1 }, (_, l) => {
        const p1 = localToSample(g, 0, l * s);
        const p2 = localToSample(g, g.cols * s, l * s);
        const outer = l === 0 || l === g.rows;
        return (
          <line key={`h${l}`} x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y}
            stroke={outer ? MAP_COLORS.gridOuter : MAP_COLORS.gridInner}
            strokeWidth={outer ? 2.1 : 1} pointerEvents="none" />
        );
      })}

      {/* 格号表头 */}
      {showHeaders && (
        <g pointerEvents="none">
          {Array.from({ length: g.cols }, (_, c) => {
            const p = localToSample(g, (c + 0.5) * s, -12);
            const fs = Math.max(9, Math.min(12, s * 0.16));
            return (
              <text key={`ch${c}`} x={p.x} y={p.y} textAnchor="middle" fontSize={fs} fontWeight="700"
                fill={MAP_COLORS.muted}>
                C{c + 1}
              </text>
            );
          })}
          {Array.from({ length: g.rows }, (_, r) => {
            const p = localToSample(g, -12, (r + 0.5) * s);
            const fs = Math.max(9, Math.min(12, s * 0.16));
            return (
              <text key={`rh${r}`} x={p.x} y={p.y + fs * 0.35} textAnchor="middle" fontSize={fs}
                fontWeight="700" fill={MAP_COLORS.muted}>
                R{r + 1}
              </text>
            );
          })}
        </g>
      )}

      {/* 点 */}
      {result.assignments.map((a) => {
        const p = a.point;
        const ring = ringOf(a);
        const isFocus = focusPointId === p.id;
        const isSelectedPoint = selectedPointId === p.id;
        const showLabel = showRingLabels && (showAllIds || ring !== null || isFocus || isSelectedPoint);
        const labelSize = a.dualBoundary ? 13 : 11.5;
        const pointClick = onPointClick
          ? {
              onClick: (e: ReactMouseEvent<SVGCircleElement>) => {
                e.stopPropagation();
                onPointClick(p.id);
              },
            }
          : {};
        return (
          <g key={p.id}>
            {isFocus && (
              <circle cx={p.x} cy={p.y} r={p.r + 3} fill="none" stroke={MAP_COLORS.select} strokeWidth="3">
                <animate attributeName="r" from={p.r + 3} to={p.r + 20} dur="1.4s" repeatCount="indefinite" />
                <animate attributeName="opacity" from="0.9" to="0" dur="1.4s" repeatCount="indefinite" />
              </circle>
            )}
            <circle
              cx={p.x} cy={p.y} r={p.r} fill={MAP_COLORS.dot} opacity="0.92"
              data-point-id={p.id}
              className={onPointClick ? 'dot-hit' : undefined}
              {...pointClick}
            />
            {ring && (
              <circle cx={p.x} cy={p.y} r={p.r + 3.2} fill="none"
                stroke={ring} strokeWidth={a.dualBoundary ? 3 : 2.1} pointerEvents="none" />
            )}
            {isSelectedPoint && !isFocus && (
              <circle cx={p.x} cy={p.y} r={p.r + 6} fill="none" stroke={MAP_COLORS.select}
                strokeWidth="2.4" strokeDasharray="4 3" pointerEvents="none" />
            )}
            {showLabel && (
              <text
                x={p.x + p.r + 5}
                y={p.y - p.r - 5}
                fontSize={labelSize}
                fontWeight={a.dualBoundary ? 800 : 700}
                fill={MAP_COLORS.ink}
                stroke="#fcfcfb"
                strokeWidth="3.2"
                paintOrder="stroke"
                pointerEvents="none"
              >
                {p.id}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}
