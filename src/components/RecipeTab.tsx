import { useMemo } from 'react';
import {
  computeSheet,
  fmtGrid,
  fmtNum,
  fmtStep,
  type AnchorSpec,
  type GridAssignment,
  type PracticeState,
  type SheetSnapshot,
} from '../lib/weigh';
import { Badge, Card, ColorDot, CommitNumberInput, timeText } from './controls';
import { ArchiveIcon, CheckIcon, SparkIcon, UndoIcon } from './icons';

const STEP_PRESETS = [0.1, 0.5, 1, 2, 5];

interface RecipeTabProps {
  state: PracticeState;
  onSetPortion: (colorId: string, portions: number) => void;
  onSetAnchor: (anchor: AnchorSpec) => void;
  onChangeStep: (step: number) => void;
  onUndoStep: () => void;
  onArchive: () => void;
}

function assignmentReason(a: GridAssignment, nameOf: (id: string) => string): string {
  const half = a.exactHalf ? '余数正好 0.50 格（卡在半格）' : `小数余数 ${a.frac.toFixed(2)} 格`;
  if (a.tieColorIds.length > 0) {
    const tied = a.tieColorIds.map(nameOf).join('、');
    return `${half}，与${tied}同余有多个选择 → 按配方固定顺序，本格判给「${nameOf(a.colorId)}」`;
  }
  return `${half}，在各色中余数最大 → 补这 1 格`;
}

export default function RecipeTab(props: RecipeTabProps) {
  const { state, onSetPortion, onSetAnchor, onChangeStep, onUndoStep, onArchive } = props;
  const { config } = state;
  const colorById = useMemo(() => new Map(config.colors.map((c) => [c.id, c])), [config.colors]);
  const nameOf = (id: string) => colorById.get(id)?.name ?? id;
  const hexOf = (id: string) => colorById.get(id)?.hex ?? '#999';

  const { sheet, errors } = useMemo(() => computeSheet(config), [config]);

  const change = state.scaleChange;
  const beforeSnap = change ? state.archive.find((a) => a.id === change.beforeSnapshotId) ?? null : null;
  const afterSnap = change ? state.archive.find((a) => a.id === change.afterSnapshotId) ?? null : null;

  const lastAssign = sheet && sheet.assignments.length > 0 ? sheet.assignments[sheet.assignments.length - 1] : null;

  const switchAnchorKind = (kind: AnchorSpec['kind']) => {
    if (kind === config.anchor.kind) return;
    if (kind === 'total') {
      onSetAnchor({ kind: 'total', grams: sheet?.targetGrams ?? config.anchor.grams });
    } else {
      const cid = config.colors[0].id;
      const row = sheet?.rows.find((r) => r.colorId === cid);
      onSetAnchor({ kind: 'color', colorId: cid, grams: row?.theoryGrams ?? config.anchor.grams });
    }
  };

  const switchLockedColor = (colorId: string) => {
    const row = sheet?.rows.find((r) => r.colorId === colorId);
    onSetAnchor({ kind: 'color', colorId, grams: row?.theoryGrams ?? config.anchor.grams });
  };

  return (
    <div className="tab-grid">
      {/* ------------------------------ 左：参数设置 ------------------------------ */}
      <div className="column settings-column">
        <Card title="称量条件" icon={<ScaleIconLocal />}>
          {state.sampleTag === 'half-grid' && (
            <div className="callout callout-sample">
              <SparkIcon width={16} height={16} />
              <div>
                <strong>内置样例 · 半格定格</strong>
                <p>
                  已固定「朱红 6.5 g」、秤刻度 1 g。朱红与柠黄的理论值都正好落在半格上，
                  只差最后 1 格——看右侧补差过程如何按固定顺序裁决。
                </p>
              </div>
            </div>
          )}

          <div className="field-block">
            <span className="field-block-label">固定哪一项的克数（其余按份数比例推导）</span>
            <div className="segmented" role="radiogroup" aria-label="固定项">
              <button
                type="button"
                role="radio"
                aria-checked={config.anchor.kind === 'total'}
                className={config.anchor.kind === 'total' ? 'seg-btn seg-active' : 'seg-btn'}
                onClick={() => switchAnchorKind('total')}
              >
                固定目标总重
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={config.anchor.kind === 'color'}
                className={config.anchor.kind === 'color' ? 'seg-btn seg-active' : 'seg-btn'}
                onClick={() => switchAnchorKind('color')}
              >
                固定某色泥
              </button>
            </div>

            {config.anchor.kind === 'total' ? (
              <div className="anchor-row">
                <CommitNumberInput
                  value={config.anchor.grams}
                  onCommit={(v) => onSetAnchor({ ...config.anchor, grams: v })}
                  min={0.1}
                  step={1}
                  ariaLabel="目标总重（克）"
                  className="anchor-input"
                />
                <span className="field-unit">g 目标总重</span>
              </div>
            ) : (
              <div className="anchor-row anchor-row-color">
                <select
                  className="select-input"
                  aria-label="选择被固定的色泥"
                  value={config.anchor.colorId ?? config.colors[0].id}
                  onChange={(e) => switchLockedColor(e.target.value)}
                >
                  {config.colors.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <CommitNumberInput
                  value={config.anchor.grams}
                  onCommit={(v) => onSetAnchor({ ...config.anchor, grams: v })}
                  min={0.1}
                  step={0.5}
                  ariaLabel={`${nameOf(config.anchor.colorId ?? '')}的固定克数`}
                  className="anchor-input"
                />
                <span className="field-unit">g</span>
              </div>
            )}
            <p className="field-help">
              {config.anchor.kind === 'total'
                ? '总重改变时，三色按份数同比缩放。'
                : `锁定「${nameOf(config.anchor.colorId ?? config.colors[0].id)}」的克数后，目标总重与其余色泥全部按比例推出。`}
            </p>
          </div>

          <div className="field-block">
            <span className="field-block-label">色泥配方份数（三组虚构数字）</span>
            <div className="portion-list">
              {config.colors.map((c, i) => (
                <div className="portion-row" key={c.id}>
                  <ColorDot hex={c.hex} size={14} />
                  <span className="portion-name">{c.name}</span>
                  <span className="portion-order">#{i + 1} 固定顺序</span>
                  <CommitNumberInput
                    value={c.portions}
                    onCommit={(v) => onSetPortion(c.id, v)}
                    min={0.1}
                    step={1}
                    ariaLabel={`${c.name}份数`}
                    className="portion-input"
                  />
                  <span className="field-unit">份</span>
                </div>
              ))}
            </div>
            <div className="portion-bar" aria-hidden>
              {config.colors.map((c) => {
                const P = config.colors.reduce((s, x) => s + x.portions, 0);
                return (
                  <span
                    key={c.id}
                    className="portion-bar-seg"
                    style={{ width: `${(c.portions / P) * 100}%`, background: c.hex }}
                    title={`${c.name} ${c.portions} 份`}
                  />
                );
              })}
            </div>
          </div>

          <div className="field-block">
            <span className="field-block-label">秤的最小刻度（每格）</span>
            <div className="step-presets">
              {STEP_PRESETS.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`chip-btn ${Math.abs(config.stepGrams - d) < 1e-9 ? 'chip-active' : ''}`}
                  onClick={() => onChangeStep(d)}
                >
                  {fmtStep(d)} g
                </button>
              ))}
              <CommitNumberInput
                value={config.stepGrams}
                onCommit={onChangeStep}
                min={0.01}
                max={100}
                step={0.1}
                ariaLabel="自定义最小刻度（克）"
                className="step-custom-input"
                format={(v) => String(parseFloat(v.toFixed(3)))}
              />
            </div>
            <p className="field-help">
              修改刻度会自动留存「调整前 / 调整后」两份称量单，可在下方对比并撤回。
            </p>
          </div>

          {errors.length > 0 && (
            <div className="error-box" role="alert">
              <strong>参数需要修正：</strong>
              <ul>
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="rule-box">
            <strong>凑格规则（固定顺序，可复现）</strong>
            <ol>
              <li>理论克数 ÷ 刻度 = 理论格数，先向下取整出各色拉的基准格。</li>
              <li>目标总重按刻度四舍五入得到目标格数，差额就是要补的整格数。</li>
              <li>补差格按「小数余数从大到小」逐格分配；余数相同（含正好半格）时，严格按上面的颜色顺序裁决。</li>
              <li>每格分配都记录在案，最后一格的归属在右侧高亮。</li>
            </ol>
          </div>
        </Card>
      </div>

      {/* ------------------------------ 右：称量单 ------------------------------ */}
      <div className="column sheet-column">
        <Card
          title="称量单：理论值 vs 实称值"
          icon={<ScaleIconLocal />}
          extra={
            sheet ? (
              sheet.targetOnGrid ? (
                <Badge tone="good">
                  <CheckIcon width={14} height={14} /> 合计对上目标
                </Badge>
              ) : (
                <Badge tone="warn">目标不在格线</Badge>
              )
            ) : (
              <Badge tone="bad">参数无效</Badge>
            )
          }
        >
          {!sheet ? (
            <div className="empty-hint">请先修正左侧标红的参数，称量单会实时计算。</div>
          ) : (
            <>
              <div className="sheet-summary">
                <div className="summary-item">
                  <span className="summary-label">理论目标总重</span>
                  <span className="summary-value">{fmtNum(sheet.targetGrams)} g</span>
                </div>
                <div className="summary-item">
                  <span className="summary-label">刻度对齐目标</span>
                  <span className="summary-value">{fmtGrid(sheet.alignedGrams, sheet.stepGrams)} g</span>
                </div>
                <div className="summary-item">
                  <span className="summary-label">秤刻度</span>
                  <span className="summary-value">{fmtStep(sheet.stepGrams)} g/格</span>
                </div>
                <div className="summary-item">
                  <span className="summary-label">实称合计</span>
                  <span className={`summary-value ${sheet.balanced ? 'text-good' : 'text-bad'}`}>
                    {fmtGrid(sheet.sumGrams, sheet.stepGrams)} g
                  </span>
                </div>
              </div>
              {!sheet.targetOnGrid && (
                <p className="warn-line">
                  目标 {fmtNum(sheet.targetGrams)} g 不是 {fmtStep(sheet.stepGrams)} g 的整数倍，
                  无法让任何秤精确显示；已把整单对齐到最近刻度合计 {fmtGrid(sheet.alignedGrams, sheet.stepGrams)} g
                  （偏差 {fmtNum(Math.abs(sheet.offGridDeltaGrams))} g）。
                </p>
              )}

              <div className="table-scroll">
                <table className="data-table sheet-table">
                  <thead>
                    <tr>
                      <th>色泥（固定顺序）</th>
                      <th className="num">理论克数</th>
                      <th className="num">理论格数</th>
                      <th className="num">实称克数</th>
                      <th className="num">秤面格数</th>
                      <th className="num">实称−理论</th>
                      <th>补差</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sheet.rows.map((r) => {
                      const isLast = lastAssign?.colorId === r.colorId;
                      const assign = sheet.assignments.find((a) => a.colorId === r.colorId);
                      return (
                        <tr key={r.colorId} className={isLast ? 'row-last-grid' : undefined}>
                          <td>
                            <span className="color-name-cell">
                              <ColorDot hex={hexOf(r.colorId)} size={14} />
                              <strong>{nameOf(r.colorId)}</strong>
                              <span className="muted">#{r.order + 1} · {r.portions} 份</span>
                            </span>
                          </td>
                          <td className="num">{fmtNum(r.theoryGrams)} g</td>
                          <td className="num muted">{fmtNum(r.theoryTicks, 2)} 格</td>
                          <td className="num">
                            <span className="actual-weight">{fmtGrid(r.grams, sheet.stepGrams)} g</span>
                          </td>
                          <td className="num">
                            {r.ticks}
                            <span className="muted"> 格</span>
                          </td>
                          <td className={`num ${r.deltaGrams > 1e-9 ? 'text-accent' : r.deltaGrams < -1e-9 ? 'text-muted2' : 'muted'}`}>
                            {r.deltaGrams > 1e-9 ? '+' : ''}
                            {fmtNum(r.deltaGrams)} g
                          </td>
                          <td>
                            {assign ? (
                              <span className={`grid-tag ${isLast ? 'grid-tag-last' : ''}`}>
                                第 {assign.gridNo} 格{isLast ? ' · 最后一格' : ''}
                              </span>
                            ) : (
                              <span className="muted">基准格内</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>合计</td>
                      <td className="num">{fmtNum(sheet.targetGrams)} g</td>
                      <td className="num muted">{fmtNum(sheet.targetTicks, 0)} 格目标</td>
                      <td className="num strong">{fmtGrid(sheet.sumGrams, sheet.stepGrams)} g</td>
                      <td className="num strong">{sheet.rows.reduce((s, r) => s + r.ticks, 0)} 格</td>
                      <td className="num" colSpan={2}>
                        {sheet.balanced ? '与对齐目标一致' : '不平衡'}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* 补差过程 */}
              <div className="trace-panel">
                <div className="trace-title">
                  <SparkIcon width={16} height={16} />
                  补差过程（逐格记录）
                </div>
                {sheet.assignments.length === 0 ? (
                  <p className="trace-empty">
                    各色按刻度向下取整后合计已正好等于目标格数，<strong>不需要补差格</strong>，所有理论值即实称值。
                  </p>
                ) : (
                  <ol className="grid-flow">
                    {sheet.assignments.map((a) => (
                      <li key={a.gridNo} className={a.gridNo === sheet.assignments.length ? 'grid-flow-last' : ''}>
                        <span className="grid-no">第 {a.gridNo} 格</span>
                        <ColorDot hex={hexOf(a.colorId)} />
                        <span className="grid-to">{nameOf(a.colorId)}</span>
                        <span className="grid-amount">+{fmtStep(sheet.stepGrams)} g</span>
                        <span className="grid-reason">{assignmentReason(a, nameOf)}</span>
                      </li>
                    ))}
                  </ol>
                )}
                <div className={`last-grid-banner ${sheet.lastGridColorId ? 'has-last' : 'no-last'}`}>
                  {sheet.lastGridColorId ? (
                    <>
                      <span className="last-grid-label">最后一格分给了</span>
                      <ColorDot hex={hexOf(sheet.lastGridColorId)} size={16} />
                      <strong className="last-grid-name">{nameOf(sheet.lastGridColorId)}</strong>
                      <span className="last-grid-amount">
                        （第 {sheet.assignments.length} 格 · +{fmtStep(sheet.stepGrams)} g）
                      </span>
                    </>
                  ) : (
                    <span>本单无需补差：没有「最后一格」需要裁决。</span>
                  )}
                </div>
              </div>
            </>
          )}
        </Card>

        {/* 刻度前后对比 + 撤回 */}
        {change && beforeSnap && afterSnap && (
          <Card
            title="刻度调整前后对比"
            icon={<ScaleIconLocal />}
            extra={
              change.undone ? (
                <Badge tone="neutral">已撤回本次调整</Badge>
              ) : (
                <Badge tone="accent">本次调整</Badge>
              )
            }
          >
            <p className="compare-meta">
              {timeText(change.at)} 把秤的刻度从 <strong>{fmtStep(change.fromStep)} g/格</strong> 改为{' '}
              <strong>{fmtStep(change.toStep)} g/格</strong>；两份称量单已分别存档，原有实称记录不会被覆盖。
            </p>
            <div className="compare-grid">
              <CompareSheet snap={beforeSnap} title={`调整前 · ${fmtStep(change.fromStep)}g 刻度`} colors={config.colors} />
              <div className="compare-arrow" aria-hidden>⇄</div>
              <CompareSheet snap={afterSnap} title={`调整后 · ${fmtStep(change.toStep)}g 刻度`} colors={config.colors} />
            </div>
            <ul className="diff-list">
              {afterSnap.sheet.rows.map((r) => {
                const b = beforeSnap.sheet.rows.find((x) => x.colorId === r.colorId);
                if (!b) return null;
                const d = r.grams - b.grams;
                return (
                  <li key={r.colorId}>
                    <ColorDot hex={hexOf(r.colorId)} />
                    <span className="diff-name">{nameOf(r.colorId)}</span>
                    <span className="diff-values">
                      {fmtGrid(b.grams, beforeSnap.sheet.stepGrams)} g
                      <span className="diff-arrow"> → </span>
                      {fmtGrid(r.grams, afterSnap.sheet.stepGrams)} g
                    </span>
                    <span className={`diff-delta ${d === 0 ? 'muted' : d > 0 ? 'text-accent' : 'text-bad'}`}>
                      {d === 0 ? '克数不变' : `${d > 0 ? '+' : ''}${fmtNum(d)} g`}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="compare-note">
              两侧格数口径不同（{fmtStep(change.fromStep)}g/格 与 {fmtStep(change.toStep)}g/格），
              因此只比较克数；各色在各自刻度下的格数见上方两份单子。
            </p>
            <div className="compare-actions">
              <button type="button" className="btn btn-secondary" onClick={onUndoStep} disabled={change.undone}>
                <UndoIcon width={16} height={16} />
                {change.undone ? '已恢复为原刻度' : `撤回本次调整（恢复 ${fmtStep(change.fromStep)} g 刻度）`}
              </button>
              <button type="button" className="btn btn-ghost" onClick={onArchive}>
                <ArchiveIcon width={16} height={16} />
                再存档当前称量单
              </button>
            </div>
          </Card>
        )}

        {/* 存档 */}
        <Card
          title={`称量单存档（${state.archive.length}）`}
          icon={<ArchiveIcon />}
          extra={
            <button type="button" className="btn btn-small btn-secondary" onClick={onArchive}>
              <ArchiveIcon width={14} height={14} /> 存档当前单
            </button>
          }
        >
          {state.archive.length === 0 ? (
            <p className="empty-hint">还没有存档。修改秤刻度时会自动留存前后两份；也可以手动存档当前称量单。</p>
          ) : (
            <div className="archive-list">
              {state.archive.map((snap) => (
                <details key={snap.id} className="archive-item">
                  <summary>
                    <span className="archive-label">{snap.label}</span>
                    <span className="archive-time">{timeText(snap.at)}</span>
                    <Badge tone="neutral">合计 {fmtGrid(snap.sheet.sumGrams, snap.sheet.stepGrams)} g</Badge>
                  </summary>
                  <div className="table-scroll">
                    <table className="data-table snapshot-table">
                      <thead>
                        <tr>
                          <th>色泥</th>
                          <th className="num">理论克数</th>
                          <th className="num">实称克数</th>
                          <th className="num">格数</th>
                          <th>最后一格</th>
                        </tr>
                      </thead>
                      <tbody>
                        {snap.sheet.rows.map((r) => {
                          const c = state.config.colors.find((x) => x.id === r.colorId);
                          const isLast = snap.sheet.lastGridColorId === r.colorId;
                          return (
                            <tr key={r.colorId} className={isLast ? 'row-last-grid' : undefined}>
                              <td>
                                <span className="color-name-cell">
                                  <ColorDot hex={c?.hex ?? '#999'} size={12} />
                                  {c?.name ?? r.colorId}
                                </span>
                              </td>
                              <td className="num muted">{fmtNum(r.theoryGrams)} g</td>
                              <td className="num strong">{fmtGrid(r.grams, snap.sheet.stepGrams)} g</td>
                              <td className="num">{r.ticks}</td>
                              <td>{isLast ? <span className="grid-tag grid-tag-last">最后一格</span> : <span className="muted">—</span>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <p className="archive-note">
                      该单生成于刻度 {fmtStep(snap.sheet.stepGrams)} g/格 · 目标 {fmtNum(snap.sheet.targetGrams)} g ·
                      补差 {snap.sheet.assignments.length} 格
                    </p>
                  </div>
                </details>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

function CompareSheet({ snap, title, colors }: { snap: SheetSnapshot; title: string; colors: PracticeState['config']['colors'] }) {
  return (
    <div className="compare-sheet">
      <div className="compare-sheet-title">{title}</div>
      <div className="table-scroll">
        <table className="data-table snapshot-table">
          <thead>
            <tr>
              <th>色泥</th>
              <th className="num">实称</th>
              <th className="num">格数</th>
            </tr>
          </thead>
          <tbody>
            {snap.sheet.rows.map((r) => {
              const c = colors.find((x) => x.id === r.colorId);
              const isLast = snap.sheet.lastGridColorId === r.colorId;
              return (
                <tr key={r.colorId} className={isLast ? 'row-last-grid' : undefined}>
                  <td>
                    <span className="color-name-cell">
                      <ColorDot hex={c?.hex ?? '#999'} size={12} />
                      {c?.name ?? r.colorId}
                    </span>
                  </td>
                  <td className="num strong">{fmtGrid(r.grams, snap.sheet.stepGrams)} g</td>
                  <td className="num">{r.ticks}{isLast ? ' ★' : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* 避免在 JSX 里直接引用未导入的图标组件名 */
function ScaleIconLocal() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3v18M7 21h10M5 7h14M5 7 2.5 13a3 3 0 0 0 5 0L5 7ZM19 7l-2.5 6a3 3 0 0 0 5 0L19 7Z" />
    </svg>
  );
}
