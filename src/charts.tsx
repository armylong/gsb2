import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  fmtPct,
  fmtPp,
  fmtInt,
  methodMeta,
  labelOn,
  deltaTrace,
  type Analysis,
  type MethodId,
} from './core';
import {
  ChartCard,
  TwinTable,
  TipBox,
  useWidth,
  useTip,
  tipPosition,
  useLesson,
  useGroupColor,
  type TipData,
} from './ui';

/* ---------------- 几何小工具 ---------------- */

/** 顶部圆角、底部直角的柱形路径（数据端 4px 圆角，基线方角） */
function topRoundedPath(x: number, y: number, w: number, h: number, r = 4): string {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  if (rr === 0) return `M${x},${y + h} L${x},${y} L${x + w},${y} L${x + w},${y + h} Z`;
  return [
    `M${x},${y + h}`,
    `L${x},${y + rr}`,
    `Q${x},${y} ${x + rr},${y}`,
    `L${x + w - rr},${y}`,
    `Q${x + w},${y} ${x + w},${y + rr}`,
    `L${x + w},${y + h}`,
    'Z',
  ].join(' ');
}

/** 水平柱：仅外端（远离零轴的一端）圆角 */
function hBarPath(xZero: number, xTip: number, y: number, h: number, r = 4): string {
  const left = Math.min(xZero, xTip);
  const right = Math.max(xZero, xTip);
  const dir = xTip >= xZero ? 1 : -1;
  const rr = Math.max(0, Math.min(r, h / 2, right - left));
  if (dir === 1) {
    // 零轴在左（方），尖端在右（圆）
    return `M${left},${y} L${right - rr},${y} Q${right},${y} ${right},${y + rr} L${right},${y + h - rr} Q${right},${y + h} ${right - rr},${y + h} L${left},${y + h} Z`;
  }
  // 尖端在左（圆），零轴在右（方）
  return `M${right},${y} L${left + rr},${y} Q${left},${y} ${left},${y + rr} L${left},${y + h - rr} Q${left},${y + h} ${left + rr},${y + h} L${right},${y + h} Z`;
}

function niceHalfDomain(maxAbsPp: number): number {
  if (!Number.isFinite(maxAbsPp) || maxAbsPp <= 0) return 10;
  const raw = maxAbsPp * 1.18;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

function trimNum(v: number, digits = 2): string {
  return String(Number(v.toFixed(digits)));
}

function useChartTip() {
  const { tip, setTip } = useTip();
  const onMove = (e: ReactMouseEvent<Element>, container: HTMLElement | null, data: Omit<TipData, 'x' | 'y'>) => {
    const p = tipPosition(e, container);
    setTip({ ...data, x: p.x, y: p.y });
  };
  return { tip, setTip, clearTip: () => setTip(null), onMove };
}

function MethodSwatch({ method }: { method: MethodId }) {
  const m = methodMeta(method);
  return <span className="swatch" style={{ background: `var(${m.colorVar})` }} aria-hidden />;
}

/* ============================================================
 * 图 1：各组过关率对比（颜色 = 做法；同一 0–100% 率轴）
 * ============================================================ */

export function GroupRateChart({ analysis }: { analysis: Analysis }) {
  const { ref, width } = useWidth<HTMLDivElement>(760);
  const { focusId, requestFocus } = useLesson();
  const { tip, clearTip, onMove } = useChartTip();
  const decimals = analysis.rounding.precision;

  const H = 312;
  const M = { top: 30, right: 14, bottom: 52, left: 44 };
  const plotW = Math.max(120, width - M.left - M.right);
  const plotH = H - M.top - M.bottom;
  const y = (r: number) => M.top + plotH * (1 - r);
  const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const gs = analysis.groups;
  const band = plotW / Math.max(1, gs.length);
  const barW = Math.max(7, Math.min(22, (band * 0.62 - 2) / 2));
  const pairW = barW * 2 + 2;

  const twinRows = gs.map((g) => [
    g.group.name + (g.group.included ? '' : '（已排除）'),
    g.cells.A.n ?? '—', g.cells.A.p ?? '—', fmtPct(g.rates.A, decimals),
    g.cells.B.n ?? '—', g.cells.B.p ?? '—', fmtPct(g.rates.B, decimals),
    g.deltaPp === null ? '—' : fmtPp(g.deltaPp, 2),
  ]);

  return (
    <ChartCard
      title="① 各组过关率：两种做法并排比"
      sub="纵轴是过关率（0–100%，同一把尺）。蓝=做法甲，橙=做法乙；柱顶数字随页面精度设置变化。点击柱条可在数据表中定位该起点组。"
      legend={
        <div className="legend">
          <span className="legend-item"><MethodSwatch method="A" />做法甲过关率</span>
          <span className="legend-item"><MethodSwatch method="B" />做法乙过关率</span>
          <span className="legend-note">柱间留白 = 组内两种做法；组与组之间是起点组</span>
        </div>
      }
      twin={<TwinTable headers={['起点组', '甲尝试', '甲过关', '甲率', '乙尝试', '乙过关', '乙率', '乙−甲']} rows={twinRows} />}
    >
      <div ref={ref} className="chart-body" onMouseLeave={clearTip}>
        <svg className="chart-svg" width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label="各起点组两种做法的过关率分组柱状图">
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid-line" x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
              <text className="axis-text" x={M.left - 8} y={y(t) + 4} textAnchor="end">{t * 100}</text>
            </g>
          ))}
          <line className="zero-line" x1={M.left} x2={width - M.right} y1={y(0)} y2={y(0)} />
          <text className="axis-label" x={M.left} y={M.top - 12}>过关率（%）</text>

          {gs.map((g, i) => {
            const cx = M.left + band * i + band / 2;
            const xA = cx - pairW / 2;
            const xB = xA + barW + 2;
            const focused = focusId === g.group.id;
            const dimmed = focusId && !focused;
            const labelY = H - M.bottom + 18;
            return (
              <g key={g.group.id} opacity={dimmed ? 0.32 : 1} style={{ transition: 'opacity .2s' }}>
                {focused ? (
                  <rect x={M.left + band * i + 2} y={M.top - 10} width={band - 4} height={plotH + 18} rx={10}
                    fill="var(--tint-a)" stroke="var(--c-a)" strokeWidth={1.5} />
                ) : null}
                {(['A', 'B'] as MethodId[]).map((m) => {
                  const cell = g.cells[m];
                  const rate = g.rates[m];
                  const bx = m === 'A' ? xA : xB;
                  const color = `var(--c-${m.toLowerCase()})`;
                  if (rate === null) {
                    return (
                      <g key={m}>
                        <rect x={bx} y={y(0) - 3} width={barW} height={3} rx={1.5} fill="var(--axis)" />
                        <text className="value-label" x={bx + barW / 2} y={y(0) - 8} textAnchor="middle" fill="var(--ink-3)">—</text>
                        <rect x={bx - 6} y={M.top} width={barW + 12} height={plotH} fill="transparent"
                          onMouseMove={(e) => onMove(e, ref.current, {
                            title: `${g.group.name} · ${methodMeta(m).name}`,
                            rows: [{ k: '状态', v: cell.status === 'zero' ? '分母为 0' : '数据不可算' }],
                            formula: cell.messages.map((mm) => mm.text).join('；'),
                          })}
                          onClick={() => requestFocus(g.group.id, true)}
                          style={{ cursor: 'pointer' }} />
                      </g>
                    );
                  }
                  const h = Math.max(2, rate * plotH);
                  const by = y(rate);
                  return (
                    <g key={m}>
                      <path d={topRoundedPath(bx, by, barW, h, 4)} fill={color} />
                      <text className="value-label" x={bx + barW / 2} y={by - 6} textAnchor="middle">
                        {fmtPct(rate, decimals)}
                      </text>
                      <rect x={bx - 6} y={M.top} width={barW + 12} height={plotH} fill="transparent"
                        onMouseMove={(e) => onMove(e, ref.current, {
                          title: `${g.group.name} · ${methodMeta(m).name}`,
                          rows: [
                            { k: '尝试人数', v: fmtInt(cell.n) },
                            { k: '过关人数', v: fmtInt(cell.p) },
                            { k: '过关率', v: fmtPct(rate, 2) },
                          ],
                          formula: `过关率 = ${cell.p} ÷ ${cell.n}`,
                        })}
                        onClick={() => requestFocus(g.group.id, true)}
                        style={{ cursor: 'pointer' }} />
                    </g>
                  );
                })}
                <text className="axis-label" x={cx} y={labelY} textAnchor="middle" fontWeight={focused ? 800 : 600}>
                  {g.group.name.length > 7 ? `${g.group.name.slice(0, 6)}…` : g.group.name}
                </text>
                {!g.group.included ? (
                  <text className="axis-text" x={cx} y={labelY + 15} textAnchor="middle" fill="var(--warn-text)">已排除出整体</text>
                ) : null}
              </g>
            );
          })}
        </svg>
        <TipBox tip={tip} containerWidth={width} />
      </div>
    </ChartCard>
  );
}

/* ============================================================
 * 图 2：权重构成（颜色 = 起点组；与图 1 的做法配色刻意分开）
 * ============================================================ */

export function WeightMixChart({ analysis }: { analysis: Analysis }) {
  const { ref, width } = useWidth<HTMLDivElement>(760);
  const { focusId, requestFocus } = useLesson();
  const colorOf = useGroupColor();
  const { tip, clearTip, onMove } = useChartTip();

  const H = 168;
  const labelW = 62;
  const x0 = labelW + 6;
  const x1 = width - 10;
  const barH = 28;
  const barY: Record<MethodId, number> = { A: 30, B: 86 };

  const slotOf = (gid: string) => analysis.groups.find((g) => g.group.id === gid)?.group.colorSlot ?? 1;

  const twinRows = (['A', 'B'] as MethodId[]).flatMap((m) =>
    analysis.totals[m].terms.map((t) => [methodMeta(m).name, t.name, t.n, fmtInt(analysis.totals[m].N), `${(t.w * 100).toFixed(1)}%`]),
  );

  return (
    <ChartCard
      title="② 权重是什么：每种做法的人都来自哪些起点组"
      sub="权重 = 该组尝试人数 ÷ 该做法总尝试人数。这里颜色代表起点组（与图①的做法蓝/橙无关）；两条条都是 100%，段宽就是权重。点段或图例可定位组。"
      legend={
        <div className="legend">
          {analysis.groups.map((g) => (
            <button key={g.group.id} className="legend-item" aria-pressed={focusId === g.group.id}
              onClick={() => requestFocus(g.group.id, true)}>
              <span className="swatch" style={{ background: colorOf(g.group.colorSlot) }} />
              {g.group.name}
            </button>
          ))}
          <span className="legend-note">段内数字为权重 %</span>
        </div>
      }
      twin={<TwinTable headers={['做法', '起点组', '尝试人数', '该做法总人数', '权重']} rows={twinRows} />}
    >
      <div ref={ref} className="chart-body" onMouseLeave={clearTip}>
        <svg className="chart-svg" width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label="两种做法在各起点组的尝试人数权重堆叠条">
          {(['A', 'B'] as MethodId[]).map((m) => {
            const total = analysis.totals[m];
            const y = barY[m];
            const trackW = x1 - x0;
            let cur = x0;
            return (
              <g key={m}>
                <text x={labelW - 8} y={y + 12} textAnchor="end" className="axis-label" style={{ fill: `var(--c-${m.toLowerCase()})` }} fontWeight={800}>
                  {methodMeta(m).name}
                </text>
                <text x={labelW - 8} y={y + 27} textAnchor="end" className="axis-text">N={fmtInt(total.N)}</text>
                {total.N === 0 ? (
                  <g>
                    <rect x={x0} y={y} width={trackW} height={barH} rx={14} fill="var(--surface-2)" stroke="var(--border)" />
                    <text className="axis-text" x={x0 + trackW / 2} y={y + barH / 2 + 4} textAnchor="middle">该做法没有纳入任何尝试人数</text>
                  </g>
                ) : (
                  total.terms.map((t) => {
                    const w = t.w;
                    const segW = w * trackW;
                    if (segW <= 0.5) return null;
                    const sx = cur;
                    cur += segW;
                    const hex = colorOf(slotOf(t.gid));
                    const focused = focusId === t.gid;
                    const dimmed = focusId && !focused;
                    const bx = sx + 1;
                    const bw = Math.max(2, segW - 2);
                    const showLabel = bw >= 40;
                    return (
                      <g key={t.gid} opacity={dimmed ? 0.3 : 1} style={{ transition: 'opacity .2s' }}>
                        <rect
                          x={bx} y={y} width={bw} height={barH} rx={4}
                          fill={hex}
                          className="mark-hit"
                          role="button" tabIndex={0}
                          aria-label={`定位到${t.name}：${methodMeta(m).name}权重 ${(w * 100).toFixed(1)}%`}
                          onMouseMove={(e) => onMove(e, ref.current, {
                            title: `${t.name} · ${methodMeta(m).name}`,
                            rows: [
                              { k: '尝试人数', v: fmtInt(t.n) },
                              { k: '该做法总人数', v: fmtInt(total.N) },
                              { k: '权重', v: `${(w * 100).toFixed(2)}%` },
                            ],
                            formula: `权重 = ${t.n} ÷ ${total.N}`,
                          })}
                          onClick={() => requestFocus(t.gid, true)}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); requestFocus(t.gid, true); } }}
                        />
                        {focused ? <rect x={bx - 1} y={y - 1} width={bw + 2} height={barH + 2} rx={5} fill="none" stroke="var(--ink)" strokeWidth={2} className="mark-focus-ring" pointerEvents="none" /> : null}
                        {showLabel ? (
                          <text x={bx + bw / 2} y={y + barH / 2 + 4} textAnchor="middle" fontSize={11} fontWeight={800} fill={labelOn(hex)} pointerEvents="none">
                            {(w * 100).toFixed(0)}%
                          </text>
                        ) : null}
                      </g>
                    );
                  })
                )}
              </g>
            );
          })}
          <text className="axis-text" x={x0} y={H - 8}>每根条按 100% 归一：段越宽，该起点组在这种做法里的人数占比越大</text>
        </svg>
        <TipBox tip={tip} containerWidth={width} />
      </div>
    </ChartCard>
  );
}

/* ============================================================
 * 图 3：整体构成（可点的块 → 定位来源起点组）
 * ============================================================ */

export function ContributionChart({ analysis }: { analysis: Analysis }) {
  const { ref, width } = useWidth<HTMLDivElement>(760);
  const { focusId, requestFocus } = useLesson();
  const colorOf = useGroupColor();
  const { tip, clearTip, onMove } = useChartTip();
  const decimals = analysis.rounding.precision;

  const H = 352;
  const M = { top: 36, right: 24, bottom: 58, left: 46 };
  const plotW = Math.max(160, width - M.left - M.right);
  const plotH = H - M.top - M.bottom;
  const y = (r: number) => M.top + plotH * (1 - r);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const colW = Math.max(40, Math.min(92, plotW * 0.2));
  const centers: Record<MethodId, number> = { A: M.left + plotW * 0.30, B: M.left + plotW * 0.70 };

  const slotOf = (gid: string) => analysis.groups.find((g) => g.group.id === gid)?.group.colorSlot ?? 1;

  const twinRows = (['A', 'B'] as MethodId[]).flatMap((m) => {
    const t = analysis.totals[m];
    return t.terms.map((tm) => [methodMeta(m).name, tm.name, tm.p, t.P, `${(tm.contribution * 100).toFixed(2)} pp`, fmtPct(t.rate, 2)]);
  });

  return (
    <ChartCard
      title="③ 整体是怎么拼出来的：点一块，找回它的起点组"
      sub="两根柱的总高度就是两种做法的整体过关率；彩色块是各起点组「过关人数 ÷ 该做法总尝试人数」的贡献，灰色块是未过关。点击任意彩色块，页面会滚动到数据表中对应的起点组行。"
      legend={
        <div className="legend">
          {analysis.groups.map((g) => (
            <button key={g.group.id} className="legend-item" aria-pressed={focusId === g.group.id}
              onClick={() => requestFocus(g.group.id, true)}>
              <span className="swatch" style={{ background: colorOf(g.group.colorSlot) }} />
              {g.group.name}
            </button>
          ))}
          <span className="legend-item"><span className="swatch" style={{ background: 'var(--grid)' }} />未过关</span>
        </div>
      }
      twin={<TwinTable headers={['做法', '起点组', '该组过关', '总过关', '对整体率贡献', '整体率']} rows={twinRows} />}
    >
      <div ref={ref} className="chart-body" onMouseLeave={clearTip}>
        <svg className="chart-svg" width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label="两种做法整体过关率按起点组贡献堆叠的构成图，色块可点击定位来源组">
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid-line" x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
              <text className="axis-text" x={M.left - 8} y={y(t) + 4} textAnchor="end">{t * 100}</text>
            </g>
          ))}
          <line className="zero-line" x1={M.left} x2={width - M.right} y1={y(0)} y2={y(0)} />
          <text className="axis-label" x={M.left} y={M.top - 14}>整体过关率（%）＝各贡献块之和</text>

          {(['A', 'B'] as MethodId[]).map((m) => {
            const total = analysis.totals[m];
            const cx = centers[m];
            const baseY = y(0);
            let cursor = baseY;
            const blocked = total.status === 'blocked';
            return (
              <g key={m} opacity={blocked ? 0.75 : 1}>
                {total.status === 'blocked' ? (
                  <text x={cx} y={M.top + 10} textAnchor="middle" fontSize={12} fontWeight={800} fill="var(--err-text)">
                    数据有误
                  </text>
                ) : total.status === 'zero' ? (
                  <text x={cx} y={M.top + 10} textAnchor="middle" fontSize={12} fontWeight={800} fill="var(--ink-3)">
                    无分母
                  </text>
                ) : null}

                {total.terms.map((t) => {
                  const c = t.contribution;
                  const segH = c * plotH;
                  if (segH <= 0.4) return null;
                  const topY = cursor - segH;
                  cursor = topY;
                  const hex = colorOf(slotOf(t.gid));
                  const focused = focusId === t.gid;
                  const dimmed = focusId && !focused;
                  const ry = topY + 1;
                  const rh = Math.max(1, segH - 2);
                  const showLabel = rh >= 16 && colW >= 44;
                  return (
                    <g key={t.gid} opacity={dimmed ? 0.28 : 1} style={{ transition: 'opacity .2s' }}>
                      <rect
                        x={cx - colW / 2} y={ry} width={colW} height={rh} rx={4}
                        fill={hex}
                        className="mark-hit"
                        role="button" tabIndex={0}
                        aria-label={`选中整体构成块：${t.name} 对${methodMeta(m).name}整体率贡献 ${(c * 100).toFixed(2)} 个百分点，定位到该组`}
                        onMouseMove={(e) => onMove(e, ref.current, {
                          title: `${t.name} → ${methodMeta(m).name}整体`,
                          rows: [
                            { k: '该组过关 / 总尝试', v: `${fmtInt(t.p)} / ${fmtInt(total.N)}` },
                            { k: '贡献', v: `${(c * 100).toFixed(2)} 个百分点` },
                          ],
                          formula: `贡献 = ${t.p} ÷ ${total.N} = ${(c * 100).toFixed(2)}%`,
                        })}
                        onClick={() => requestFocus(t.gid, true)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); requestFocus(t.gid, true); } }}
                      />
                      {focused ? (
                        <rect x={cx - colW / 2 - 2} y={ry - 2} width={colW + 4} height={rh + 4} rx={6} fill="none" stroke="var(--ink)" strokeWidth={2.2} pointerEvents="none" className="mark-focus-ring" />
                      ) : null}
                      {showLabel ? (
                        <text x={cx} y={ry + rh / 2 + 4} textAnchor="middle" fontSize={11} fontWeight={800} fill={labelOn(hex)} pointerEvents="none">
                          {(c * 100).toFixed(1)}
                        </text>
                      ) : null}
                    </g>
                  );
                })}

                {/* 未过关灰色块：位于柱顶，即 y(整体率) 到 y(100%) 之间 */}
                {total.rate !== null ? (() => {
                  const rem = 1 - total.rate;
                  const topY = y(1);
                  const bottomY = y(total.rate);
                  const segH = Math.max(1, bottomY - topY);
                  const ry = topY + 1;
                  const rh = Math.max(1, segH - 2);
                  const showLabel = rh >= 20 && colW >= 44;
                  return (
                    <g>
                      <rect x={cx - colW / 2} y={ry} width={colW} height={rh} rx={4} fill="var(--grid)">
                        <title>{`未过关：${total.N - total.P} 人（${(rem * 100).toFixed(1)}%）`}</title>
                      </rect>
                      {showLabel ? (
                        <text x={cx} y={ry + rh / 2 + 4} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--ink-2)" pointerEvents="none">
                          未过关 {(rem * 100).toFixed(0)}%
                        </text>
                      ) : null}
                    </g>
                  );
                })() : null}

                {/* 整体率总标签：最后绘制，落在彩色堆顶交界，带表面色描边保证在灰块上可读 */}
                {total.rate !== null ? (
                  <text
                    x={cx}
                    y={y(total.rate) - 8}
                    textAnchor="middle"
                    fontSize={14}
                    fontWeight={800}
                    fill="var(--ink)"
                    style={{ paintOrder: 'stroke', stroke: 'var(--surface)', strokeWidth: 3.5 }}
                  >
                    {fmtPct(total.rate, decimals)}
                  </text>
                ) : null}

                <text x={cx} y={baseY + 24} textAnchor="middle" fontSize={13.5} fontWeight={800} fill={`var(--c-${m.toLowerCase()})`}>
                  {methodMeta(m).name}
                </text>
                <text x={cx} y={baseY + 42} textAnchor="middle" className="axis-text">
                  {fmtInt(total.P)} / {fmtInt(total.N)} 人过关
                </text>
              </g>
            );
          })}
        </svg>
        <TipBox tip={tip} containerWidth={width} />
      </div>
    </ChartCard>
  );
}

/* ============================================================
 * 图 4：组内差值 vs 整体差值（跨零图）
 * ============================================================ */

export function DeltaChart({ analysis }: { analysis: Analysis }) {
  const { ref, width } = useWidth<HTMLDivElement>(760);
  const { focusId, requestFocus, openTrace } = useLesson();
  const { tip, clearTip, onMove } = useChartTip();

  interface Row {
    key: string;
    name: string;
    pp: number | null;
    kind: 'group' | 'overall';
    gid?: string;
    excluded?: boolean;
  }
  const rows: Row[] = [
    ...analysis.groups.map((g) => ({
      key: g.group.id,
      name: g.group.name,
      pp: g.deltaPp,
      kind: 'group' as const,
      gid: g.group.id,
      excluded: !g.group.included,
    })),
    { key: '__overall__', name: '整体差值', pp: analysis.deltaPp, kind: 'overall' as const },
  ];
  const maxAbs = Math.max(0, ...rows.map((r) => Math.abs(r.pp ?? 0)));
  const domain = niceHalfDomain(maxAbs);

  const rowH = 40;
  const H = 24 + rows.length * rowH + 26;
  const M = { top: 14, right: 78, bottom: 24, left: 122 };
  const plotW = Math.max(160, width - M.left - M.right);
  const zeroX = M.left + plotW / 2;
  const x = (pp: number) => zeroX + (pp / domain) * (plotW / 2);
  const ticks = [-domain, -domain / 2, 0, domain / 2, domain];

  const twinRows = rows.map((r) => [
    r.name + (r.excluded ? '（已排除）' : ''),
    r.pp === null ? '不可算' : fmtPp(r.pp, 2),
    r.kind === 'overall' ? '全部纳入组求和' : '组内 乙率−甲率',
  ]);

  return (
    <ChartCard
      title="④ 差值跨过零了吗：组内方向 vs 整体方向"
      sub="横条从中间零轴伸出：向右＝做法乙更高，向左＝做法甲更高，单位是百分点（pp）。最后一条是整体差值。辛普森场景里前几条全在右侧、整体却在左侧。"
      toolbar={
        <button className="btn btn-sm btn-ghost" onClick={() => openTrace(deltaTrace(analysis))}>
          整体差值明细
        </button>
      }
      legend={
        <div className="legend">
          <span className="legend-item"><span className="swatch" style={{ background: 'var(--pos)' }} />乙 − 甲 &gt; 0（乙更高）</span>
          <span className="legend-item"><span className="swatch" style={{ background: 'var(--neg)' }} />乙 − 甲 &lt; 0（甲更高）</span>
          <span className="legend-note">加粗行为整体；点组内条可定位</span>
        </div>
      }
      twin={<TwinTable headers={['比较对象', '差值（乙−甲）', '口径']} rows={twinRows} />}
    >
      <div ref={ref} className="chart-body" onMouseLeave={clearTip}>
        <svg className="chart-svg" width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label="各起点组与整体的做法差值发散条形图">
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid-line" x1={x(t)} x2={x(t)} y1={M.top} y2={H - M.bottom} />
              <text className="axis-text" x={x(t)} y={H - 8} textAnchor="middle">{trimNum(t)}</text>
            </g>
          ))}
          <line className="zero-line" x1={zeroX} x2={zeroX} y1={M.top - 4} y2={H - M.bottom} strokeWidth={1.8} />
          <text className="axis-label" x={M.left} y={10}>差值（百分点 pp）</text>

          {rows.map((r, i) => {
            const ry = M.top + i * rowH;
            const barH = r.kind === 'overall' ? 22 : 15;
            const by = ry + (rowH - barH) / 2;
            const focused = r.gid && focusId === r.gid;
            const dimmed = focusId && r.gid && !focused;
            const sign = r.pp === null ? 0 : Math.abs(r.pp) < 1e-9 ? 0 : r.pp > 0 ? 1 : -1;
            const color = sign > 0 ? 'var(--pos)' : sign < 0 ? 'var(--neg)' : 'var(--axis)';
            const labelX = r.pp === null ? zeroX : x(r.pp);
            return (
              <g key={r.key} opacity={dimmed ? 0.32 : 1} style={{ transition: 'opacity .2s' }}>
                {r.kind === 'overall' ? (
                  <rect x={M.left - 8} y={ry + 2} width={plotW + 16} height={rowH - 6} rx={10} fill="var(--surface-2)" stroke="var(--border)" />
                ) : null}
                {focused ? <rect x={M.left - 8} y={ry + 2} width={plotW + 16} height={rowH - 6} rx={10} fill="var(--tint-a)" stroke="var(--c-a)" strokeWidth={1.2} /> : null}
                <text x={M.left - 12} y={ry + rowH / 2 + 4} textAnchor="end"
                  fontSize={r.kind === 'overall' ? 13.5 : 12.5} fontWeight={r.kind === 'overall' ? 800 : 650}
                  fill={r.excluded ? 'var(--ink-3)' : 'var(--ink)'}>
                  {r.name}{r.excluded ? '（排除）' : ''}
                </text>
                {r.pp === null ? (
                  <text className="value-label" x={zeroX + 8} y={by + barH / 2 + 4} fill="var(--ink-3)">不可算</text>
                ) : (
                  <>
                    <path d={hBarPath(zeroX, labelX, by, barH, 4)} fill={color}
                      className={r.kind === 'group' ? 'mark-hit' : undefined}
                      role={r.kind === 'group' ? 'button' : undefined}
                      tabIndex={r.kind === 'group' ? 0 : undefined}
                      aria-label={r.kind === 'group' ? `定位到${r.name}，差值 ${fmtPp(r.pp, 2)}` : undefined}
                      onMouseMove={(e) => onMove(e, ref.current, {
                        title: `${r.name} · 乙 − 甲`,
                        rows: [{ k: '差值', v: fmtPp(r.pp, 2) }],
                        formula: r.kind === 'overall' ? '整体率乙 − 整体率甲' : '组内乙过关率 − 组内甲过关率',
                      })}
                      onClick={() => {
                        if (r.kind === 'group' && r.gid) requestFocus(r.gid, true);
                        else openTrace(deltaTrace(analysis));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          if (r.kind === 'group' && r.gid) requestFocus(r.gid, true);
                          else openTrace(deltaTrace(analysis));
                        }
                      }}
                    />
                    <text className="value-label" x={r.pp >= 0 ? labelX + 7 : labelX - 7} y={by + barH / 2 + 4}
                      textAnchor={r.pp >= 0 ? 'start' : 'end'} fontSize={r.kind === 'overall' ? 12.5 : 11.5} fontWeight={800}>
                      {r.kind === 'overall' ? fmtPp(r.pp, 2) : `${r.pp > 0 ? '+' : r.pp < 0 ? '−' : ''}${trimNum(Math.abs(r.pp), 2)}`}
                    </text>
                  </>
                )}
              </g>
            );
          })}
        </svg>
        <TipBox tip={tip} containerWidth={width} />
      </div>
    </ChartCard>
  );
}

/* ============================================================
 * 图 5：整体差值分解（组内效应 + 权重结构效应 = 合计）
 * ============================================================ */

export function DecompChart({ analysis }: { analysis: Analysis }) {
  const { ref, width } = useWidth<HTMLDivElement>(760);
  const { openTrace } = useLesson();
  const { tip, clearTip, onMove } = useChartTip();
  const d = analysis.decomp;

  const H = 300;
  const M = { top: 26, right: 18, bottom: 48, left: 52 };
  const plotW = Math.max(160, width - M.left - M.right);
  const plotH = H - M.top - M.bottom;

  if (!d) {
    return (
      <ChartCard title="⑤ 为什么会反：差值的两笔账"
        sub="把整体差值拆成「各组内变化」与「人数权重结构」两部分。"
        note="当前有起点组的两种过关率无法计算（未填 / 零分母 / 越界），分解图暂不可用；修正数据后会自动出现。">
        <div ref={ref} className="chart-body">
          <div className="denom-empty">需要所有纳入组的两种做法都有可算的过关率</div>
        </div>
      </ChartCard>
    );
  }

  const values = [d.withinPp, d.mixPp, d.totalPp];
  const domain = niceHalfDomain(Math.max(...values.map((v) => Math.abs(v))));
  const y = (pp: number) => M.top + plotH * (1 - (pp + domain) / (2 * domain));
  const zeroY = y(0);
  const colW = Math.max(46, Math.min(76, plotW * 0.18));
  const xs = [M.left + plotW * 0.22, M.left + plotW * 0.5, M.left + plotW * 0.78];
  const ticks = [-domain, -domain / 2, 0, domain / 2, domain];

  const bar = (cx: number, v0: number, v1: number, color: string, key: string, data: Omit<TipData, 'x' | 'y'>, click?: () => void) => {
    const yA = y(v0);
    const yB = y(v1);
    const top = Math.min(yA, yB);
    const h = Math.max(2, Math.abs(yB - yA));
    const tipData = data;
    return (
      <g key={key}>
        <path d={topRoundedPath(cx - colW / 2, top, colW, h, 4)} fill={color}
          className={click ? 'mark-hit' : undefined}
          onClick={click}
          onMouseMove={(e) => onMove(e, ref.current, tipData)}
          style={click ? { cursor: 'pointer' } : undefined} />
      </g>
    );
  };

  return (
    <ChartCard
      title="⑤ 一笔账拆开看：组内效应 vs 权重结构效应"
      sub="Δ = 组内效应（各组自己的提升按平均权重加权）＋ 结构效应（两种做法面对的起点组配比不同）。两笔相加正好等于图④的整体差值。"
      legend={
        <div className="legend">
          <span className="legend-item"><span className="swatch" style={{ background: 'var(--pos)' }} />正贡献</span>
          <span className="legend-item"><span className="swatch" style={{ background: 'var(--neg)' }} />负贡献</span>
          <span className="legend-item"><span className="swatch" style={{ background: 'var(--ink)' }} />合计 Δ（点击看明细）</span>
        </div>
      }
      note={
        <div>
          <strong>读法：</strong>组内效应 {fmtPp(d.withinPp, 2)} 是正的（每个组内乙确实更高）；权重结构效应 {fmtPp(d.mixPp, 2)} 是大负数
          （乙把更多人放在低过关率组）。两者相加 {fmtPp(d.totalPp, 2)}，与整体差值一致。
          <div className="formula-box" style={{ marginTop: 8 }}>
{`Δ = Σ w̄₉·(r_乙₉ − r_甲₉)  +  Σ (w_乙₉ − w_甲₉)·(r_乙₉ + r_甲₉)/2
   组内效应 = ${d.withinPp.toFixed(2)} pp      结构效应 = ${d.mixPp.toFixed(2)} pp
   合计     = ${d.totalPp.toFixed(2)} pp`}
          </div>
        </div>
      }
    >
      <div ref={ref} className="chart-body" onMouseLeave={clearTip}>
        <svg className="chart-svg" width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label="整体差值的组内效应与权重结构效应分解瀑布图">
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid-line" x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
              <text className="axis-text" x={M.left - 8} y={y(t) + 4} textAnchor="end">{trimNum(t)}</text>
            </g>
          ))}
          <line className="zero-line" x1={M.left} x2={width - M.right} y1={zeroY} y2={zeroY} />

          {/* 连接细线 */}
          <line x1={xs[0] + colW / 2} x2={xs[1] - colW / 2} y1={y(d.withinPp)} y2={y(d.withinPp)} stroke="var(--ink-3)" strokeWidth={1} />
          <line x1={xs[1] + colW / 2} x2={xs[2] - colW / 2} y1={y(d.totalPp)} y2={y(d.totalPp)} stroke="var(--ink-3)" strokeWidth={1} />

          {bar(xs[0], 0, d.withinPp, d.withinPp >= 0 ? 'var(--pos)' : 'var(--neg)', 'within', {
            title: '组内效应（within）',
            rows: [{ k: '数值', v: fmtPp(d.withinPp, 2) }],
            formula: 'Σ w̄₉ × (乙组率 − 甲组率)',
          })}
          {bar(xs[1], d.withinPp, d.totalPp, d.mixPp >= 0 ? 'var(--pos)' : 'var(--neg)', 'mix', {
            title: '权重结构效应（mix）',
            rows: [{ k: '数值', v: fmtPp(d.mixPp, 2) }],
            formula: 'Σ (w_乙₉ − w_甲₉) × 两组平均率',
          })}
          {bar(xs[2], 0, d.totalPp, 'var(--ink)', 'total', {
            title: '合计整体差值',
            rows: [{ k: '数值', v: fmtPp(d.totalPp, 2) }],
            formula: '组内效应 + 结构效应',
          }, () => openTrace(deltaTrace(analysis)))}

          {/* 端值标签 */}
          <text className="value-label" x={xs[0]} y={y(d.withinPp) + (d.withinPp >= 0 ? -8 : 16)} textAnchor="middle" fontSize={12.5} fontWeight={800}>
            {fmtPp(d.withinPp, 2)}
          </text>
          <text className="value-label" x={xs[1]} y={y(d.totalPp) + (d.mixPp >= 0 ? -8 : 16)} textAnchor="middle" fontSize={12.5} fontWeight={800}>
            {fmtPp(d.mixPp, 2)}
          </text>
          <text className="value-label" x={xs[2]} y={y(d.totalPp) + (d.totalPp >= 0 ? -8 : 16)} textAnchor="middle" fontSize={13.5} fontWeight={800}>
            {fmtPp(d.totalPp, 2)}
          </text>

          {[
            ['组内效应', '每组自己的提升'],
            ['权重结构效应', '人数配比差异'],
            ['合计 Δ', '整体 乙−甲'],
          ].map(([t1, t2], i) => (
            <g key={i}>
              <text className="axis-label" x={xs[i]} y={H - 26} textAnchor="middle" fontWeight={800}>{t1}</text>
              <text className="axis-text" x={xs[i]} y={H - 10} textAnchor="middle">{t2}</text>
            </g>
          ))}
        </svg>
        <TipBox tip={tip} containerWidth={width} />
      </div>
    </ChartCard>
  );
}

/* ============================================================
 * 权重实验室：两种做法的双柱迷你图（0–100% 率轴）
 * ============================================================ */

export function RatePairChart({ a, b, precision, label }: { a: number | null; b: number | null; precision: number; label: string }) {
  const { ref, width } = useWidth<HTMLDivElement>(360);
  const H = 196;
  const M = { top: 26, right: 12, bottom: 34, left: 38 };
  const plotW = Math.max(120, width - M.left - M.right);
  const plotH = H - M.top - M.bottom;
  const y = (r: number) => M.top + plotH * (1 - r);
  const centers: Record<MethodId, number> = { A: M.left + plotW * 0.32, B: M.left + plotW * 0.68 };
  const colW = Math.max(34, Math.min(64, plotW * 0.24));

  return (
    <div ref={ref} className="chart-body" style={{ margin: 0 }}>
      <svg className="chart-svg" width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label={`${label}：做法甲与做法乙整体过关率`}>
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line className="grid-line" x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
            <text className="axis-text" x={M.left - 7} y={y(t) + 4} textAnchor="end">{t * 100}</text>
          </g>
        ))}
        <line className="zero-line" x1={M.left} x2={width - M.right} y1={y(0)} y2={y(0)} />
        {(['A', 'B'] as MethodId[]).map((m) => {
          const r = m === 'A' ? a : b;
          const cx = centers[m];
          if (r === null) {
            return (
              <g key={m}>
                <rect x={cx - colW / 2} y={y(0) - 3} width={colW} height={3} rx={1.5} fill="var(--axis)" />
                <text className="value-label" x={cx} y={y(0) - 8} textAnchor="middle" fill="var(--ink-3)">不可算</text>
                <text className="axis-label" x={cx} y={H - 12} textAnchor="middle" fill={`var(--c-${m.toLowerCase()})`} fontWeight={800}>{methodMeta(m).name}</text>
              </g>
            );
          }
          const h = Math.max(2, r * plotH);
          return (
            <g key={m}>
              <path d={topRoundedPath(cx - colW / 2, y(r), colW, h, 4)} fill={`var(--c-${m.toLowerCase()})`} />
              <text className="value-label" x={cx} y={y(r) - 7} textAnchor="middle" fontSize={13} fontWeight={800}>{fmtPct(r, precision)}</text>
              <text className="axis-label" x={cx} y={H - 12} textAnchor="middle" fill={`var(--c-${m.toLowerCase()})`} fontWeight={800}>{methodMeta(m).name}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
