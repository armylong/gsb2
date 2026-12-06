import { useState } from 'react';
import {
  type Column,
  type Direction,
  type EditImpact,
  type HoleId,
  type Lacing,
  type PendingEdit,
  dirText,
  holeKey,
  usedHoles,
} from '../model/lacing';

interface Props {
  lacing: Lacing;
  pending: PendingEdit | null;
  impact: EditImpact | null;
  acknowledged: string[];
  canCommit: boolean;
  onStartEdit: (edit: PendingEdit) => void;
  onAck: (key: string) => void;
  onCancel: () => void;
  onCommit: () => void;
}

const COLUMNS: Column[] = ['A', 'B'];

function InsertForm({
  lacing,
  index,
  initial,
  onStartEdit,
}: {
  lacing: Lacing;
  index: number;
  initial?: { endId: Column; from: HoleId; to: HoleId; dir: Direction };
  onStartEdit: (edit: PendingEdit) => void;
}) {
  const at = Math.max(0, Math.min(index, lacing.passes.length));
  const defaultLoc =
    lacing.passes.filter((p, i) => i < at && p.endId === 'A').at(-1)?.to ??
    lacing.anchors[0].hole;
  const [endId, setEndId] = useState<Column>(initial?.endId ?? 'A');
  const [from, setFrom] = useState<string>(initial ? holeKey(initial.from) : holeKey(defaultLoc));
  const [to, setTo] = useState<string>(
    initial ? holeKey(initial.to) : `B${Math.min(1, lacing.rows - 1)}`,
  );
  const [dir, setDir] = useState<Direction>(initial?.dir ?? 'up');
  const used = usedHoles(lacing);

  const parseHole = (s: string): HoleId => ({ col: s[0] as Column, row: Number(s.slice(1)) });

  // 只在用户改字段时派发新的待确认编辑, 避免 effect 触发的渲染循环
  const update = (patch: Partial<{ endId: Column; from: string; to: string; dir: Direction }>) => {
    const nextEnd = patch.endId ?? endId;
    let nextFrom = patch.from ?? from;
    if (patch.endId && patch.endId !== endId) {
      const loc =
        lacing.passes.filter((p, i) => i < at && p.endId === patch.endId).at(-1)?.to ??
        lacing.anchors.find((a) => a.endId === patch.endId)!.hole;
      nextFrom = holeKey(loc);
    }
    const nextTo = patch.to ?? to;
    const nextDir = patch.dir ?? dir;
    setEndId(nextEnd);
    setFrom(nextFrom);
    setTo(nextTo);
    setDir(nextDir);
    onStartEdit({
      kind: 'insert',
      index: at,
      draft: {
        endId: nextEnd,
        from: parseHole(nextFrom),
        to: parseHole(nextTo),
        dir: nextDir,
      },
    });
  };

  const holeOptions = Array.from({ length: lacing.rows }, (_, r) =>
    COLUMNS.map((c) => `${c}${r}`),
  ).flat();

  return (
    <div className="insert-form">
      <h4>插入一处穿孔（位置：第 {at + 1} 段之前）</h4>
      <label>
        线端
        <span className="seg-toggle">
          {COLUMNS.map((c) => (
            <button
              key={c}
              type="button"
              className={endId === c ? `active end-${c}` : ''}
              onClick={() => update({ endId: c })}
            >
              {c} 端
            </button>
          ))}
        </span>
      </label>
      <label>
        从哪个孔出发
        <select value={from} onChange={(e) => update({ from: e.target.value })}>
          {holeOptions.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </label>
      <label>
        穿到哪个孔
        <select value={to} onChange={(e) => update({ to: e.target.value })}>
          {holeOptions.map((k) => (
            <option key={k} value={k} disabled={used.has(k)}>
              {k}
              {used.has(k) ? '（已占用）' : ''}
            </option>
          ))}
        </select>
      </label>
      <label>
        进出方向
        <span className="seg-toggle">
          <button type="button" className={dir === 'up' ? 'active' : ''} onClick={() => update({ dir: 'up' })}>
            从孔下向上穿出
          </button>
          <button type="button" className={dir === 'down' ? 'active' : ''} onClick={() => update({ dir: 'down' })}>
            从孔上向下穿入
          </button>
        </span>
      </label>
      <p className="form-hint">
        预览：{endId} 端 {from} → {to}，{dirText(dir)}
      </p>
    </div>
  );
}

export function EditPanel(props: Props) {
  const { lacing, pending, impact, acknowledged, canCommit, onStartEdit, onAck, onCancel, onCommit } = props;

  if (!pending || !impact) {
    return (
      <aside className="edit-panel empty">
        <h3>改动与影响分析</h3>
        <p>在左侧步骤里选择「在此前插入」「移除」或「翻转上下方向」，这里会先展示受影响的交叉，确认后才真正改动。</p>
      </aside>
    );
  }

  const title =
    pending.kind === 'insert'
      ? '插入穿孔'
      : pending.kind === 'remove'
        ? `移除第 ${pending.index + 1} 处穿孔`
        : `翻转第 ${pending.index + 1} 处的进出方向`;

  return (
    <aside className="edit-panel">
      <h3>{title} · 影响预览</h3>

      {pending.kind === 'insert' && (
        <InsertForm
          key={`${pending.index}:${holeKey(pending.draft.to)}`}
          lacing={lacing}
          index={pending.index}
          initial={pending.draft}
          onStartEdit={onStartEdit}
        />
      )}
      {pending.kind !== 'insert' && (
        <p className="edit-desc">
          {pending.kind === 'remove'
            ? '移除后该线端会自动从当前所在孔继续，后续步骤的起点会被自动修正。'
            : '翻转后该段在鞋面上方 / 鞋舌下之间切换，交叉关系随之变化。'}
        </p>
      )}

      {impact.errors.length > 0 && (
        <div className="impact-block errors">
          <h4>无法提交的问题</h4>
          <ul>
            {impact.errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {impact.repairs.length > 0 && (
        <div className="impact-block repairs">
          <h4>自动修正（{impact.repairs.length}）</h4>
          <ul>
            {impact.repairs.map((r) => (
              <li key={r.passId}>
                <code>{r.passId}</code>：{r.note}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="impact-block removed">
        <h4>无法保留的交叉（{impact.removed.length}）— 需逐个确认舍弃</h4>
        {impact.removed.length === 0 && <p className="muted">没有交叉会丢失。</p>}
        <ul>
          {impact.removed.map((c) => {
            const acked = acknowledged.includes(c.key);
            return (
              <li key={c.key} className={acked ? 'acked' : ''}>
                <label>
                  <input type="checkbox" checked={acked} onChange={() => onAck(c.key)} />
                  {c.a.endId} 与 {c.b.endId} 的交叉（原 {c.over} 端压线）将消失
                </label>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="impact-block added">
        <h4>改动后新增的交叉（{impact.added.length}）</h4>
        {impact.added.length === 0 && <p className="muted">不产生新交叉。</p>}
        <ul>
          {impact.added.map((c) => (
            <li key={c.key}>
              {c.a.endId} 与 {c.b.endId} 交叉，默认 {c.over} 端压线（可在图上点击交叉点调换）
            </li>
          ))}
        </ul>
      </div>

      <div className="impact-block kept">
        <h4>继续保留的交叉（{impact.kept.length}）</h4>
        {impact.kept.length === 0 && <p className="muted">无。</p>}
        <ul>
          {impact.kept.map((c) => (
            <li key={c.key}>
              {c.a.endId} 与 {c.b.endId} 的交叉保留，仍由 {c.over} 端压线（含你之前的手动调整）
            </li>
          ))}
        </ul>
      </div>

      <div className="edit-actions">
        <button className="primary" disabled={!canCommit} onClick={onCommit}>
          确认应用改动
        </button>
        <button onClick={onCancel}>放弃，暂不改</button>
        {!canCommit && impact.removed.length > 0 && impact.errors.length === 0 && (
          <p className="muted">请先勾选全部无法保留的交叉。</p>
        )}
      </div>
    </aside>
  );
}
