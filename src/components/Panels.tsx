import type {
  AdjustmentResult,
  AllocMethod,
  ImportedTable,
  RouteModel,
  RouteRecord,
} from '../types';
import { compassText, fmt, fmtSigned } from '../lib/geometry';
import GapZoom from './GapZoom';

/* ============================ 闭合差分析 ============================ */

export function AnalysisCard({ route, model }: { route: RouteRecord; model: RouteModel }) {
  const r = model.residual;
  const mag = model.residualMagnitude;
  const incomplete = !model.allComplete;

  return (
    <section className="card" aria-label="闭合差分析">
      <div className="card-head">
        <h2 className="card-title">
          <span className="title-ico" aria-hidden="true">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
              <path d="M12 7v5l3.5 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </span>
          那截差值
        </h2>
        {incomplete ? (
          <span className="badge badge-warn">记录未录全</span>
        ) : mag !== null && mag < 1e-7 ? (
          <span className="badge badge-green">已闭合</span>
        ) : (
          <span className="badge badge-red">闭合差 {fmt(mag, 2)} m</span>
        )}
      </div>
      <div className="card-body">
        {r && mag !== null ? (
          <>
            <div className="gap-hero">
              <span className="gap-value">{fmt(mag, 2)}</span>
              <span className="gap-unit">米</span>
            </div>
            <div className="gap-direction">
              指定闭合点 B 在实际终点 E 的
              <b> {compassText(model.residualBearing)} </b>
              方向（方位 {fmt(model.residualBearing, 1)}°，从正北顺时针）。
              <br />
              即手记终点落在闭合点的反方向：
              {model.endpointRelativeTarget && (
                <>
                  {' '}
                  E−B = ({fmtSigned(model.endpointRelativeTarget.dx, 2)},{' '}
                  {fmtSigned(model.endpointRelativeTarget.dy, 2)}) m。
                </>
              )}
            </div>

            <div className="axis-tiles">
              <div className="tile">
                <div className="k">
                  水平差 Δx = Bx − Ex
                  {r.dx > 1e-7 ? '·需向东' : r.dx < -1e-7 ? '·需向西' : '·无'}
                </div>
                <div className="v" style={{ color: 'var(--critical-text)' }}>
                  {fmtSigned(r.dx, 2)} m
                </div>
              </div>
              <div className="tile">
                <div className="k">
                  竖直差 Δy = By − Ey
                  {r.dy > 1e-7 ? '·需向北' : r.dy < -1e-7 ? '·需向南' : '·无'}
                </div>
                <div className="v" style={{ color: 'var(--critical-text)' }}>
                  {fmtSigned(r.dy, 2)} m
                </div>
              </div>
            </div>

            <table className="reconcile" aria-label="坐标对账">
              <thead>
                <tr>
                  <th>项目</th>
                  <th>x / 东 (m)</th>
                  <th>y / 北 (m)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>起点 O</td>
                  <td>{fmt(route.origin.x, 2)}</td>
                  <td>{fmt(route.origin.y, 2)}</td>
                </tr>
                <tr>
                  <td>指定闭合点 B</td>
                  <td>{fmt(route.target.x, 2)}</td>
                  <td>{fmt(route.target.y, 2)}</td>
                </tr>
                <tr>
                  <td>应有总位移 B−O</td>
                  <td>{fmtSigned(model.requiredNet.dx, 2)}</td>
                  <td>{fmtSigned(model.requiredNet.dy, 2)}</td>
                </tr>
                <tr>
                  <td>手记各段 ΣΔ</td>
                  <td>{fmtSigned(model.measuredSum.dx, 2)}</td>
                  <td>{fmtSigned(model.measuredSum.dy, 2)}</td>
                </tr>
                <tr>
                  <td>闭合差 e = B−E</td>
                  <td>{fmtSigned(r.dx, 2)}</td>
                  <td>{fmtSigned(r.dy, 2)}</td>
                </tr>
              </tbody>
            </table>

            <GapZoom model={model} target={route.target} />
            <p className="method-note">
              各段对终点的位移贡献（Δx / Δy、累计坐标）见下方「逐段手记表」，点击任意一行可在平面图上高亮对应段。
            </p>
          </>
        ) : (
          <div className="banner banner-warn">
            <span className="banner-ico">⚠</span>
            <span>起点信息缺失，无法计算闭合差。</span>
          </div>
        )}

        {incomplete && (
          <div className="banner banner-warn" style={{ marginTop: 10 }}>
            <span className="banner-ico">⚠</span>
            <span>
              第 {(model.firstIncompleteIndex ?? 0) + 1} 段记录未录全，链条在该处截断：平面图与上表只显示可确定的
              {model.knownPrefixCount} 段；缺录段及其后各段不定位、不参与合拢。补全格子后自动恢复完整复核。
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

/* ============================ 合拢试调 ============================ */

interface AdjustCardProps {
  route: RouteRecord;
  method: AllocMethod;
  onMethodChange: (m: AllocMethod) => void;
  adjustment: AdjustmentResult;
  other: AdjustmentResult;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onLockAll: () => void;
  onUnlockAll: () => void;
}

export function AdjustCard({
  route,
  method,
  onMethodChange,
  adjustment,
  other,
  selectedId,
  onSelect,
  onLockAll,
  onUnlockAll,
}: AdjustCardProps) {
  const lockedCount = route.segments.filter((s) => s.locked).length;
  const allLocked = lockedCount === route.segments.length && route.segments.length > 0;
  const closed = adjustment.feasible && adjustment.remainingMagnitude < 1e-6;
  const activeMax = Math.max(0, ...adjustment.segments.map((s) => magnitude(s.correction)));
  const otherMax = Math.max(0, ...other.segments.map((s) => magnitude(s.correction)));

  return (
    <section className="card" aria-label="合拢试调">
      <div className="card-head">
        <h2 className="card-title">
          <span className="title-ico" aria-hidden="true">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none">
              <path d="M4 7h16M4 12h10M4 17h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              <circle cx="18" cy="16" r="3.2" stroke="currentColor" strokeWidth="2" />
              <path d="M20.3 18.3 22 20" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </span>
          课堂合拢
        </h2>
        <span className="badge badge-orange">{method === 'equal' ? '平均分配' : '长度比例'}</span>
      </div>
      <div className="card-body">
        <div className="seg-control" role="radiogroup" aria-label="合拢分配方式">
          <button
            type="button"
            role="radio"
            aria-checked={method === 'equal'}
            className={method === 'equal' ? 'active' : undefined}
            onClick={() => onMethodChange('equal')}
          >
            剩余差平均分给可改段
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={method === 'length'}
            className={method === 'length' ? 'active' : undefined}
            onClick={() => onMethodChange('length')}
          >
            按段长比例分配
          </button>
        </div>
        <p className="method-note">
          把闭合差向量 e = B − E 作为“位移校正”加到每个可改段的 Δx/Δy 上：平均法每段得 e/n；比例法每段得 e·Lᵢ/ΣL。
          校正之和恰为 e，所以修正后终点精确落在指定闭合点。锁定段校正为 0、位移不变；手记数据本身永不被改写。
        </p>

        <div className="lock-row">
          <span className="lock-summary">
            锁定 <b>{lockedCount}</b> / {route.segments.length} 段
            {allLocked && '（全部锁定）'}
          </span>
          <button type="button" className="btn btn-quiet" style={{ padding: '5px 10px', fontSize: 12 }} onClick={onLockAll}>
            全部锁定
          </button>
          <button type="button" className="btn btn-quiet" style={{ padding: '5px 10px', fontSize: 12 }} onClick={onUnlockAll}>
            全部解锁
          </button>
        </div>

        <div style={{ marginTop: 12 }}>
          {closed ? (
            <div className="banner banner-ok" role="status">
              <span className="banner-ico">✓</span>
              <span>
                已合拢：{adjustment.editableCount} 个可改段按「{method === 'equal' ? '平均分配' : '长度比例'}」吸收了全部{' '}
                {fmt(adjustment.residualMagnitude, 2)} m 差值；修正终点 = ({fmt(adjustment.endpoint.x, 2)},{' '}
                {fmt(adjustment.endpoint.y, 2)})，与指定闭合点重合（剩余 {fmt(adjustment.remainingMagnitude, 8)} m，浮点量级）。
              </span>
            </div>
          ) : adjustment.feasible ? (
            <div className="banner banner-info" role="status">
              <span className="banner-ico">●</span>
              <span>分配已计算，剩余差值 {fmt(adjustment.remainingMagnitude, 3)} m。</span>
            </div>
          ) : (
            <div className={`banner ${allLocked ? 'banner-err' : 'banner-warn'}`} role="alert">
              <span className="banner-ico">{allLocked ? '🔒' : '⚠'}</span>
              <span>{adjustment.blockReason}</span>
            </div>
          )}
        </div>

        <div className="section-label">
          两种分法对照
          <span className="hint">表中为每段分到的校正量 |δ|（米），点击段名查看向量明细</span>
        </div>
        <table className="mini-table" aria-label="两种分配方式逐段校正量对照">
          <thead>
            <tr>
              <th>段</th>
              <th style={method === 'equal' ? { color: 'var(--blue-strong)' } : undefined}>平均法 |δ|</th>
              <th style={method === 'length' ? { color: 'var(--orange)' } : undefined}>比例法 |δ|</th>
            </tr>
          </thead>
          <tbody>
            {route.segments.map((seg, i) => {
              const eq = method === 'equal' ? adjustment.segments[i] : other.segments[i];
              const len = method === 'length' ? adjustment.segments[i] : other.segments[i];
              return (
                <tr key={seg.id} className={selectedId === seg.id ? 'active-method' : undefined}>
                  <td>
                    <button type="button" className="seg-link" title={`在图上定位第 ${i + 1} 段`} onClick={() => onSelect(seg.id)}>
                      {i + 1}. {seg.name}
                      {seg.locked ? ' 🔒' : ''}
                    </button>
                  </td>
                  <td title={vectorTitle(eq.correction)}>{fmt(magnitude(eq.correction), 3)}</td>
                  <td title={vectorTitle(len.correction)}>{fmt(magnitude(len.correction), 3)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="method-note">
          当前「{method === 'equal' ? '平均法' : '比例法'}」单段最大校正 {fmt(activeMax, 3)} m；
          另一法 {method === 'equal' ? '比例法' : '平均法'} 最大 {fmt(otherMax, 3)} m。切换上方方式，平面图中的橙色试调路径会即时变化。
        </p>
      </div>
    </section>
  );
}

function magnitude(v: { dx: number; dy: number }): number {
  return Math.hypot(v.dx, v.dy);
}

function vectorTitle(v: { dx: number; dy: number }): string {
  return `δx=${fmtSigned(v.dx, 3)}, δy=${fmtSigned(v.dy, 3)} m`;
}

/* ============================ 选中段详情 ============================ */

interface DetailCardProps {
  route: RouteRecord;
  model: RouteModel;
  adjustment: AdjustmentResult;
  other: AdjustmentResult;
  selectedId: string | null;
  imported: ImportedTable | null;
  onFocusMap: () => void;
}

export function DetailCard({ route, model, adjustment, other, selectedId, imported, onFocusMap }: DetailCardProps) {
  const seg = route.segments.find((s) => s.id === selectedId) ?? null;
  if (!seg) {
    return (
      <section className="card" aria-label="选中段详情">
        <div className="card-head">
          <h2 className="card-title">选中段详情</h2>
        </div>
        <div className="card-body">
          <p className="detail-empty">点击平面图中的某一段，或点击记录表的一行，这里会显示该段原来的位移与分到的改变量。</p>
          <button type="button" className="btn btn-quiet" onClick={onFocusMap}>
            在平面图中查看
          </button>
        </div>
      </section>
    );
  }

  const i = route.segments.findIndex((s) => s.id === seg.id);
  const rs = model.resolved[i];
  const as = adjustment.segments[i];
  const otherAs = other.segments[i];
  const importedRow = imported?.rows.find((r) => r.segmentId === seg.id) ?? null;

  return (
    <section className="card" aria-label={`第 ${i + 1} 段详情`}>
      <div className="card-head">
        <h2 className="card-title">
          第 {i + 1} 段 · {seg.name}
        </h2>
        {seg.locked ? <span className="badge badge-violet">已锁定</span> : <span className="badge badge-blue">可改段</span>}
        {rs?.complete ? <span className="badge badge-green">记录完整</span> : <span className="badge badge-warn">未录全</span>}
        <div className="head-spacer">
          <button type="button" className="btn btn-quiet" style={{ padding: '5px 10px', fontSize: 12 }} onClick={onFocusMap}>
            图上定位
          </button>
        </div>
      </div>
      <div className="card-body">
        <dl className="dl-grid">
          <dt>朝向录入</dt>
          <dd>
            {seg.angleMode === 'absolute' ? '绝对方位' : '相对转角'} {fmt(seg.angleInput, 1)}°
          </dd>
          <dt>累计原值 → 归一方位</dt>
          <dd>
            {rs?.cumulativeBearing === null || rs?.cumulativeBearing === undefined
              ? '角度缺失'
              : `${fmt(rs.cumulativeBearing, 1)}° → ${fmt(rs.bearing, 1)}°`}
            {rs && rs.wrapTurns !== 0 && <span className="sub">跨过 {Math.abs(rs.wrapTurns)} 整圈（绘图按归一值）</span>}
          </dd>
          <dt>步数 × 步长</dt>
          <dd>
            {seg.steps === null ? '步数未录' : `${seg.steps} 步`} × {seg.pace === null ? '步长未录' : `${fmt(seg.pace, 3)} m/步`}
            {rs?.length !== null && rs?.length !== undefined && <span className="sub">段长 {fmt(rs.length, 2)} m</span>}
          </dd>
          <dt>原位移 d（手记）</dt>
          <dd>
            {rs?.displacement ? (
              <>
                ({fmtSigned(rs.displacement.dx, 2)}, {fmtSigned(rs.displacement.dy, 2)}) m
                <span className="sub">
                  距离 {fmt(rs.length, 2)} m · 方位 {fmt(rs.bearing, 1)}°
                </span>
              </>
            ) : (
              '无法确定'
            )}
          </dd>
          {rs?.start && rs?.end && (
            <>
              <dt>起点 / 终点坐标</dt>
              <dd>
                ({fmt(rs.start.x, 2)}, {fmt(rs.start.y, 2)}) → ({fmt(rs.end.x, 2)}, {fmt(rs.end.y, 2)})
              </dd>
            </>
          )}
          {importedRow && (
            <>
              <dt>读回表中的位移</dt>
              <dd>
                ({fmtSigned(importedRow.dx, 3)}, {fmtSigned(importedRow.dy, 3)}) m
                <span className="sub">来自 {imported?.fileName}</span>
              </dd>
            </>
          )}
        </dl>

        {rs?.complete && as && (
          <>
            <div className="change-box">
              <div className="change-title">
                <span>
                  本方案改变量 Δd（{methodLabel(adjustment.method)}）
                </span>
                <span style={{ color: 'var(--ink-3)', fontWeight: 600 }}>
                  权重 {fmt(as.weight, 2)}
                </span>
              </div>
              {seg.locked ? (
                <div className="banner banner-info" style={{ margin: 0 }}>
                  <span className="banner-ico">🔒</span>
                  <span>该段已锁定：校正为 (0, 0)，修正后位移与手记完全一致。</span>
                </div>
              ) : (
                <>
                  <div className="change-vector">
                    <div className="cv">
                      <div className="k">δx 东向</div>
                      <div className="v" style={{ color: 'var(--blue-strong)' }}>{fmtSigned(as.correction.dx, 3)}</div>
                    </div>
                    <div className="cv">
                      <div className="k">δy 北向</div>
                      <div className="v" style={{ color: 'var(--blue-strong)' }}>{fmtSigned(as.correction.dy, 3)}</div>
                    </div>
                    <div className="cv">
                      <div className="k">改变量 |δ|</div>
                      <div className="v">{fmt(magnitude(as.correction), 3)} m</div>
                    </div>
                  </div>
                  <dl className="dl-grid" style={{ marginTop: 10 }}>
                    <dt>修正后位移 d′</dt>
                    <dd>
                      ({fmtSigned(as.adjusted.dx, 2)}, {fmtSigned(as.adjusted.dy, 2)}) m
                    </dd>
                    <dt>段长变化</dt>
                    <dd>
                      {fmt(as.originalLength, 2)} → {fmt(as.adjustedLength, 2)} m
                      <span className="sub">ΔL = {fmtSigned(as.lengthDelta, 3)} m</span>
                    </dd>
                    <dt>方位变化（最短转角）</dt>
                    <dd>
                      {fmt(as.originalBearing, 1)}° → {fmt(as.adjustedBearing, 1)}°
                      <span className="sub">Δθ = {fmtSigned(as.bearingDelta, 2)}°</span>
                    </dd>
                  </dl>
                </>
              )}
            </div>

            {!seg.locked && otherAs && (
              <div className="method-compare">
                <div className="section-label" style={{ margin: '12px 0 2px' }}>
                  另一种分法给本段的改变量
                </div>
                <div className="mc-row">
                  <span className="mc-method">平均分配</span>
                  <span className="mc-val">
                    ({fmtSigned(adjustment.method === 'equal' ? as.correction.dx : otherAs.correction.dx, 3)},{' '}
                    {fmtSigned(adjustment.method === 'equal' ? as.correction.dy : otherAs.correction.dy, 3)}) m · |δ|{' '}
                    {fmt(magnitude(adjustment.method === 'equal' ? as.correction : otherAs.correction), 3)}
                  </span>
                </div>
                <div className="mc-row">
                  <span className="mc-method">长度比例</span>
                  <span className="mc-val">
                    ({fmtSigned(adjustment.method === 'length' ? as.correction.dx : otherAs.correction.dx, 3)},{' '}
                    {fmtSigned(adjustment.method === 'length' ? as.correction.dy : otherAs.correction.dy, 3)}) m · |δ|{' '}
                    {fmt(magnitude(adjustment.method === 'length' ? as.correction : otherAs.correction), 3)}
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function methodLabel(m: AllocMethod): string {
  return m === 'equal' ? '平均分配' : '长度比例';
}

/* ============================ 读回校验 ============================ */

export function ImportCard({ imported, onClear }: { imported: ImportedTable; onClear: () => void }) {
  const ok = imported.residualMagnitude < 1e-4;
  return (
    <section className="card" aria-label="调整表读回校验">
      <div className="card-head">
        <h2 className="card-title">
          <span className="title-ico" aria-hidden="true" style={{ color: 'var(--aqua)' }}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none">
              <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          读回调整表
        </h2>
        <span className={`badge ${ok ? 'badge-green' : 'badge-warn'}`}>{ok ? '重加后合拢' : '重加后仍有差'}</span>
        <div className="head-spacer">
          <button type="button" className="btn btn-quiet" style={{ padding: '5px 10px', fontSize: 12 }} onClick={onClear}>
            清除读回层
          </button>
        </div>
      </div>
      <div className="card-body">
        <div className="import-box">
          <div className="import-head">
            <span>📄 {imported.fileName}</span>
            <span style={{ fontWeight: 500, fontSize: 11.5, opacity: 0.8 }}>{imported.importedAt}</span>
          </div>
          <div style={{ marginTop: 6 }}>
            读到 <b>{imported.rowCount}</b> 行位移（匹配当前记录 {imported.matchedCount} 段），按表中位移从起点重新累加：
          </div>
          <div style={{ marginTop: 4 }}>
            修正终点 = (<code>{fmt(imported.rebuiltEndpoint.x, 4)}</code>, <code>{fmt(imported.rebuiltEndpoint.y, 4)}</code>) m
          </div>
          <div style={{ marginTop: 4 }}>
            距指定基点剩余差 <b>{fmt(imported.residualMagnitude, 4)} m</b>
            {ok ? ' —— 与导出的修正终点一致，往返成立。' : ' —— 表中位移与当前基点不完全闭合（可能在 Excel 中改过数值）。'}
          </div>
          {imported.warnings.map((w, i) => (
            <div key={i} className="import-warn">
              ⚠ {w}
            </div>
          ))}
          <div className="method-note" style={{ color: 'var(--aqua)' }}>
            平面图上的青色点线即按读回位移重画的路径。
          </div>
        </div>
      </div>
    </section>
  );
}
