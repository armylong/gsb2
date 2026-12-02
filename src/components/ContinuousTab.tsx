import { useMemo } from 'react';
import {
  analyzeContinuation,
  fmtGrid,
  fmtNum,
  fmtStep,
  stepNetGrams,
  type PracticeState,
} from '../lib/weigh';
import { Badge, Card, ColorDot, CommitNumberInput } from './controls';
import {
  AlertIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BeakerIcon,
  CheckIcon,
  PlusIcon,
  TrashIcon,
} from './icons';

interface ContinuousTabProps {
  state: PracticeState;
  onAddLog: () => void;
  onRemoveLog: (id: string) => void;
  onMoveLog: (id: string, dir: -1 | 1) => void;
  onSetLogColor: (id: string, colorId: string) => void;
  onSetLogCum: (id: string, grams: number) => void;
  onSetLogNet: (id: string, grams: number) => void;
  onSetStock: (colorId: string, grams: number) => void;
  onApplyTarget: (grams: number) => void;
}

export default function ContinuousTab({
  state,
  onAddLog,
  onRemoveLog,
  onMoveLog,
  onSetLogColor,
  onSetLogCum,
  onSetLogNet,
  onSetStock,
  onApplyTarget,
}: ContinuousTabProps) {
  const { config, log } = state;
  const nameOf = (id: string) => config.colors.find((c) => c.id === id)?.name ?? id;
  const hexOf = (id: string) => config.colors.find((c) => c.id === id)?.hex ?? '#999';
  const fmtByStep = (v: number) => fmtGrid(v, config.stepGrams);

  const analysis = useMemo(() => analyzeContinuation(state), [state]);
  const aggByColor = useMemo(() => {
    const m = new Map<string, number>();
    analysis.rows.forEach((r) => m.set(r.colorId, r.usedGrams));
    return m;
  }, [analysis]);

  const grandNet = log.reduce((sum, _, i) => sum + stepNetGrams(log, i), 0);

  return (
    <div className="continuous-layout">
      <Card
        title="同一只容器 · 连续加料记录"
        icon={<BeakerIcon />}
        extra={<Badge tone="neutral">{log.length} 笔</Badge>}
      >
          <p className="page-intro">
            容器已去皮：每一步直接读秤面的<strong>累计克数</strong>填入，页面按加入顺序列出每步
            <strong>实际净重</strong>（本笔累计 − 上笔累计）。
          </p>

          <div className="table-scroll">
            <table className="data-table log-table">
              <thead>
                <tr>
                  <th className="col-step">步</th>
                  <th>加入色泥</th>
                  <th className="num">秤面累计读数</th>
                  <th className="num">本步实际净重</th>
                  <th>校验</th>
                  <th className="col-ops">操作</th>
                </tr>
              </thead>
              <tbody>
                {log.length === 0 && (
                  <tr>
                    <td colSpan={6} className="empty-cell">
                      还没有加料记录。点下方「加一笔」开始，或在页首载入内置样例。
                    </td>
                  </tr>
                )}
                {log.map((step, i) => {
                  const net = stepNetGrams(log, i);
                  const offGrid = Math.abs(step.cumGrams / config.stepGrams - Math.round(step.cumGrams / config.stepGrams)) > 1e-6;
                  const negative = net < -1e-9;
                  return (
                    <tr key={step.id} className={negative ? 'row-invalid' : undefined}>
                      <td className="col-step">
                        <span className="step-no">{i + 1}</span>
                      </td>
                      <td>
                        <span className="color-select-cell">
                          <ColorDot hex={hexOf(step.colorId)} size={12} />
                          <select
                            className="select-input select-input-inline"
                            aria-label={`第 ${i + 1} 步加入的色泥`}
                            value={step.colorId}
                            onChange={(e) => onSetLogColor(step.id, e.target.value)}
                          >
                            {config.colors.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </span>
                      </td>
                      <td className="num">
                        <CommitNumberInput
                          value={step.cumGrams}
                          onCommit={(v) => onSetLogCum(step.id, v)}
                          min={0}
                          step={config.stepGrams}
                          ariaLabel={`第 ${i + 1} 步秤面累计读数（克）`}
                          className="cell-input"
                          format={fmtByStep}
                          invalid={offGrid}
                        />
                      </td>
                      <td className="num">
                        <CommitNumberInput
                          value={net}
                          onCommit={(v) => onSetLogNet(step.id, v)}
                          step={config.stepGrams}
                          ariaLabel={`第 ${i + 1} 步实际净重（克，可修正）`}
                          className={`cell-input cell-net ${negative ? 'num-input-invalid' : ''}`}
                          format={fmtByStep}
                          invalid={negative}
                        />
                      </td>
                      <td>
                        {negative ? (
                          <span className="cell-warn" title="累计读数小于上一笔，净重为负">
                            <AlertIcon width={14} height={14} /> 负净重
                          </span>
                        ) : offGrid ? (
                          <span className="cell-warn" title="该累计不在当前刻度格线上（可能是旧刻度记录，已保留原值）">
                            <AlertIcon width={14} height={14} /> 非格线
                          </span>
                        ) : (
                          <span className="cell-ok">
                            <CheckIcon width={14} height={14} /> 格线内
                          </span>
                        )}
                      </td>
                      <td className="col-ops">
                        <span className="row-ops">
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => onMoveLog(step.id, -1)}
                            disabled={i === 0}
                            aria-label={`上移第 ${i + 1} 步`}
                            title="调整加入顺序"
                          >
                            <ArrowUpIcon width={15} height={15} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => onMoveLog(step.id, 1)}
                            disabled={i === log.length - 1}
                            aria-label={`下移第 ${i + 1} 步`}
                            title="调整加入顺序"
                          >
                            <ArrowDownIcon width={15} height={15} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn icon-btn-danger"
                            onClick={() => onRemoveLog(step.id)}
                            aria-label={`删除第 ${i + 1} 步`}
                            title="删除这笔"
                          >
                            <TrashIcon width={15} height={15} />
                          </button>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {log.length > 0 && (
                <tfoot>
                  <tr>
                    <td colSpan={3} className="num strong">
                      累计投料合计（Σ 净重）
                    </td>
                    <td className="num strong text-good">{fmtGrid(grandNet, config.stepGrams)} g</td>
                    <td colSpan={2} className="muted">
                      末笔秤面读数 {fmtGrid(log[log.length - 1].cumGrams, config.stepGrams)} g
                      {Math.abs(grandNet - log[log.length - 1].cumGrams) > 1e-6 ? '（与末笔累计不一致，请检查）' : ''}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          <div className="log-actions">
            <button type="button" className="btn btn-primary" onClick={onAddLog}>
              <PlusIcon width={16} height={16} /> 加一笔加料
            </button>
            <span className="log-cascade-hint">
              改错两种方式：① 改「累计读数」→ 本笔与下一笔净重自动重算；② 改「实际净重」→
              本笔及之后所有累计读数按差值平移，后续净重保持不变。
            </span>
          </div>
        </Card>

      <div className="continuous-bottom">
        {/* 材料库存上限 */}
        <Card title="剩余材料上限（库存总量）" icon={<BeakerIcon />}>
          <p className="field-help">
            库存按这批练习开始时的总量填写，锅中已加量会从中扣减；放大诊断据此判断材料是否凑得成。
          </p>
          <div className="stock-list">
            {config.colors.map((c) => {
              const used = aggByColor.get(c.id) ?? 0;
              const remaining = Math.max(0, c.stockGrams - used);
              const overStock = used > c.stockGrams + 1e-6;
              return (
                <div className="stock-row" key={c.id}>
                  <ColorDot hex={c.hex} size={14} />
                  <span className="portion-name">{c.name}</span>
                  <span className="stock-used muted">已下锅 {fmtNum(used)} g</span>
                  <CommitNumberInput
                    value={c.stockGrams}
                    onCommit={(v) => onSetStock(c.id, v)}
                    min={0}
                    step={1}
                    ariaLabel={`${c.name}库存总量（克）`}
                    className="stock-input"
                  />
                  <span className="field-unit">g 上限</span>
                  <Badge tone={overStock ? 'bad' : remaining < 1 ? 'warn' : 'neutral'}>
                    剩余 {fmtNum(remaining)} g
                  </Badge>
                </div>
              );
            })}
          </div>
        </Card>

        {/* 放大诊断 */}
        <Card
          title="加多了？整批放大与材料诊断"
          icon={<AlertIcon />}
          extra={
            analysis.rows.length === 0 ? (
              <Badge tone="neutral">无记录</Badge>
            ) : analysis.feasible ? (
              <Badge tone="good">
                <CheckIcon width={14} height={14} /> 材料可继续
              </Badge>
            ) : (
              <Badge tone="bad">
                <AlertIcon width={14} height={14} /> 凑不成 · 无解
              </Badge>
            )
          }
        >
          {log.length === 0 ? (
            <div className="empty-hint">
              录入加料记录后，这里会自动：① 识别哪种颜色加多了；② 算出把整批放大到能继续使用的最低目标；
              ③ 对照库存上限，定位到底差在哪一项。
            </div>
          ) : (
            <>
              {analysis.triggered ? (
                <div className="callout callout-warn">
                  <AlertIcon width={18} height={18} />
                  <div>
                    <strong>检测到中途超加</strong>
                    <ul>
                      {analysis.overAdded.map((o) => (
                        <li key={o.colorId}>
                          <ColorDot hex={hexOf(o.colorId)} size={12} />
                          「{nameOf(o.colorId)}」已加入 <strong>{fmtNum(o.addedGrams)} g</strong>，
                          超过当前称量单计划的 {fmtNum(o.plannedGrams)} g
                          （多 {fmtNum(o.addedGrams - o.plannedGrams)} g）。
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : (
                <div className="callout callout-ok">
                  <CheckIcon width={18} height={18} />
                  <div>
                    <strong>当前加料与配方计划一致</strong>
                    <p>各颜色实加量未超过当前称量单，按配方页的称量单继续即可；若稍后改出超加，这里会重新计算。</p>
                  </div>
                </div>
              )}

              {analysis.bindingColorId && (
                <div className="scaleup-target">
                  <div className="scaleup-target-main">
                    <span className="summary-label">整批放大到继续使用的最低目标总重</span>
                    <span className="scaleup-target-value">
                      {fmtNum(analysis.minTargetGrams)} <small>g</small>
                    </span>
                    <span className="field-help">
                      由相对份数加得最多的「{nameOf(analysis.bindingColorId)}」（已加 {fmtNum(analysis.rows.find((r) => r.colorId === analysis.bindingColorId)?.usedGrams ?? 0)} g
                      / {config.colors.find((c) => c.id === analysis.bindingColorId)?.portions} 份）决定：
                      T* = 份数总和 × max(已加 ÷ 份数)。落格对齐后合计{' '}
                      {analysis.sheet ? fmtGrid(analysis.sheet.alignedGrams, config.stepGrams) : '—'} g。
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => onApplyTarget(analysis.sheet?.alignedGrams ?? analysis.minTargetGrams)}
                  >
                    把该目标应用到配方页
                  </button>
                </div>
              )}

              <div className="table-scroll">
                <table className="data-table continuation-table">
                  <thead>
                    <tr>
                      <th>色泥</th>
                      <th className="num">锅中已有</th>
                      <th className="num">放大单实称</th>
                      <th className="num">还需补加</th>
                      <th className="num">库存上限</th>
                      <th className="num">剩余</th>
                      <th>判定</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analysis.rows.map((r) => (
                      <tr key={r.colorId} className={r.feasible ? undefined : 'row-shortage'}>
                        <td>
                          <span className="color-name-cell">
                            <ColorDot hex={hexOf(r.colorId)} size={14} />
                            <strong>{nameOf(r.colorId)}</strong>
                            <span className="muted">#{r.portions} 份</span>
                          </span>
                        </td>
                        <td className="num">{fmtNum(r.usedGrams)} g</td>
                        <td className="num strong">{fmtGrid(r.finalGrams, config.stepGrams)} g</td>
                        <td className="num">{r.needAddGrams > 1e-9 ? `+${fmtNum(r.needAddGrams)} g` : '—'}</td>
                        <td className="num">{fmtNum(r.stockGrams)} g</td>
                        <td className={`num ${r.remainingGrams < 1e-9 ? 'text-bad' : 'muted'}`}>{fmtNum(r.remainingGrams)} g</td>
                        <td>
                          {r.feasible ? (
                            <Badge tone="good">够</Badge>
                          ) : (
                            <Badge tone="bad">
                              缺 {fmtNum(r.gapGrams)} g
                            </Badge>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {!analysis.feasible && (
                <div className="diagnosis-box diagnosis-bad" role="alert">
                  <div className="diagnosis-title">
                    <AlertIcon width={18} height={18} />
                    当前材料凑不成 —— 差在以下项目
                  </div>
                  <ul className="shortage-list">
                    {analysis.shortages.map((r) => (
                      <li key={r.colorId}>
                        <ColorDot hex={hexOf(r.colorId)} size={13} />
                        <strong>「{nameOf(r.colorId)}」</strong>：最低放大单需要 {fmtGrid(r.finalGrams, config.stepGrams)} g，
                        库存上限只有 {fmtNum(r.stockGrams)} g，<strong>总量缺口 {fmtNum(r.gapGrams)} g</strong>；
                        其中锅里已用 {fmtNum(r.usedGrams)} g、库存剩余 {fmtNum(r.remainingGrams)} g，
                        而完成比例还需补 {fmtNum(r.needAddGrams)} g，
                        <strong className="text-bad">补料缺口 {fmtNum(r.finishGapGrams)} g</strong>。
                      </li>
                    ))}
                  </ul>
                  <p className="diagnosis-foot">
                    按比例继续放大只会让每色需求同步增加，无法绕过上限。可尝试：调高该色库存上限、
                    回到台账用「改实际净重」把多记的一笔改对，或调整配方份数后再看诊断。
                    （可载入「加错无解」样例复现本局面。）
                  </p>
                </div>
              )}

              {analysis.feasible && analysis.bindingColorId && (
                <div className="diagnosis-box diagnosis-good">
                  <div className="diagnosis-title">
                    <CheckIcon width={18} height={18} />
                    可以继续：按上表「还需补加」逐色加料即可凑成整批
                  </div>
                  <p className="diagnosis-foot">
                    最低目标 {fmtNum(analysis.minTargetGrams)} g 已把锅中现有料全部纳入比例；
                    所有最终实称值都落在 {fmtStep(config.stepGrams)} g 刻度上，且不超过各色库存。
                    点击「把该目标应用到配方页」可查看完整称量单与补差归属。
                  </p>
                </div>
              )}
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
