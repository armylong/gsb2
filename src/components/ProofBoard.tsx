import { getIconDef, setList, sharedIconNames, useIconTheme } from '../icons';
import type { IconInstance, SetId } from '../icons';
import { Icon } from '../icons/Icon';
import { ManifestPanel } from './ManifestPanel';

export interface ProofActions {
  add: (setId: SetId, iconName: string) => void;
  duplicate: (uid: string) => void;
  remove: (uid: string) => void;
  move: (uid: string, dir: -1 | 1) => void;
  switchSet: (uid: string, setId: SetId) => void;
  setSize: (uid: string, size: number) => void;
  setOverride: (uid: string, layerId: string, color: string | null) => void;
}

interface ProofBoardProps {
  instances: IconInstance[];
  actions: ProofActions;
  isolated: boolean;
  onToggleIsolated: (v: boolean) => void;
  removedPartIds: ReadonlySet<string>;
}

const PRESET_COLORS = ['#dc2626', '#d97706', '#059669', '#2563eb', '#7c3aed', '#db2777', '#0891b2'];

function ColorEditor({
  inst,
  onSetOverride,
}: {
  inst: IconInstance;
  onSetOverride: (uid: string, layerId: string, color: string | null) => void;
}) {
  const def = getIconDef(inst.setId, inst.iconName);
  if (!def) return null;
  const fillLayers = def.layers.filter((l) => !l.cutout);

  return (
    <div className="color-editor">
      <p className="editor-hint">
        只改本枚（uid 尾号 <code>{inst.uid.slice(-4)}</code>）的 layer，其他实例的同色保持不变
      </p>
      {fillLayers.map((layer) => {
        const current = inst.overrides[layer.id];
        return (
          <div key={layer.id} className="color-row">
            <label className="color-label" title={layer.note}>
              <code>{layer.id}</code>
              <span className="color-layer-note">{layer.note}</span>
            </label>
            <input
              type="color"
              aria-label={`${inst.iconName} 的 ${layer.id} 层颜色`}
              value={current ?? '#888888'}
              onChange={(e) => onSetOverride(inst.uid, layer.id, e.target.value)}
            />
            <div className="preset-row" role="group" aria-label={`${layer.id} 预设色`}>
              {PRESET_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="preset-dot"
                  style={{ background: c }}
                  aria-label={`设为 ${c}`}
                  onClick={() => onSetOverride(inst.uid, layer.id, c)}
                />
              ))}
            </div>
            {current && (
              <button
                type="button"
                className="link-btn"
                onClick={() => onSetOverride(inst.uid, layer.id, null)}
              >
                恢复默认
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function InstanceCard({
  inst,
  index,
  total,
  actions,
  removedPartIds,
}: {
  inst: IconInstance;
  index: number;
  total: number;
  actions: ProofActions;
  removedPartIds: ReadonlySet<string>;
}) {
  const theme = useIconTheme();
  const def = getIconDef(inst.setId, inst.iconName);

  return (
    <article className="instance-card" data-uid={inst.uid}>
      <header className="card-head">
        <span className="card-title">
          <strong>{def?.label ?? inst.iconName}</strong>
          <code>{inst.setId}/{inst.iconName}</code>
        </span>
        <span className="uid-tag" title="实例唯一标识，配色覆盖按它隔离">
          #{inst.uid.slice(-4)}
        </span>
      </header>

      <div className="card-stage">
        <Icon
          setId={inst.setId}
          iconName={inst.iconName}
          size={inst.size}
          overrides={inst.overrides}
          removedPartIds={removedPartIds}
          label={`${def?.label ?? inst.iconName}，${inst.size} 像素`}
        />
      </div>

      <div className="card-controls">
        <label className="mini-control">
          套装
          <select
            aria-label={`切换 ${inst.iconName} 的套装`}
            value={inst.setId}
            onChange={(e) => actions.switchSet(inst.uid, e.target.value as SetId)}
          >
            {setList.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </label>

        <label className="mini-control">
          大小 {inst.size}px
          <input
            type="range"
            min={20}
            max={72}
            value={inst.size}
            aria-label={`${inst.iconName} 大小`}
            onChange={(e) => actions.setSize(inst.uid, Number(e.target.value))}
          />
        </label>
      </div>

      <ColorEditor inst={inst} onSetOverride={actions.setOverride} />

      <ManifestPanel
        setId={inst.setId}
        iconName={inst.iconName}
        theme={theme}
        overrides={inst.overrides}
        removedPartIds={removedPartIds}
      />

      <footer className="card-actions">
        <button type="button" className="link-btn" disabled={index === 0}
          aria-label={`前移 ${inst.iconName}`}
          onClick={() => actions.move(inst.uid, -1)}>← 前移</button>
        <button type="button" className="link-btn" disabled={index === total - 1}
          aria-label={`后移 ${inst.iconName}`}
          onClick={() => actions.move(inst.uid, 1)}>后移 →</button>
        <button type="button" className="link-btn"
          onClick={() => actions.duplicate(inst.uid)}>复制一枚</button>
        <button type="button" className="link-btn danger"
          aria-label={`删除 ${inst.iconName} 实例`}
          onClick={() => actions.remove(inst.uid)}>删除</button>
      </footer>
    </article>
  );
}

export function ProofBoard({ instances, actions, isolated, onToggleIsolated, removedPartIds }: ProofBoardProps) {
  const grouped = sharedIconNames.map((name) => ({
    name,
    cards: instances
      .map((inst, idx) => ({ inst, idx }))
      .filter(({ inst }) => inst.iconName === name),
  })).filter((g) => g.cards.length > 0);

  const composite = instances
    .map((inst, idx) => ({ inst, idx }))
    .filter(({ inst }) => !sharedIconNames.includes(inst.iconName));

  return (
    <div className="proof-board">
      <div className="proof-toolbar">
        <label className="switch-line">
          <input
            type="checkbox"
            checked={isolated}
            onChange={(e) => onToggleIsolated(e.target.checked)}
          />
          <span>
            <strong>id 命名空间隔离</strong>
            <em>（关掉可复现：一枚的镂空/渐变被另一枚劫持）</em>
          </span>
        </label>

        <div className="add-row">
          <span>添加实例：</span>
          {setList.map((set) => (
            <div key={set.id} className="add-group">
              <span className="add-set-label">{set.label}</span>
              {set.icons.map((icon) => (
                <button
                  key={icon.name}
                  type="button"
                  className="add-chip"
                  title={icon.note}
                  onClick={() => actions.add(set.id, icon.name)}
                >
                  <Icon setId={set.id} iconName={icon.name} size={16} decorative />
                  {icon.name}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>

      <section className="proof-groups">
        <h3>同名图标对照行（内部名相同、形状随套装不同）</h3>
        {grouped.length === 0 && <p className="empty-hint">还没有实例，从上方添加。</p>}
        {grouped.map((group) => (
          <div key={group.name} className="proof-row" role="group" aria-label={`同名图标 ${group.name} 对照行`}>
            <div className="row-label">
              <code>{group.name}</code>
              <span>{group.cards.length} 枚</span>
            </div>
            <div className="row-cards">
              {group.cards.map(({ inst, idx }) => (
                <InstanceCard
                  key={inst.uid}
                  inst={inst}
                  index={idx}
                  total={instances.length}
                  actions={actions}
                  removedPartIds={removedPartIds}
                />
              ))}
            </div>
          </div>
        ))}
      </section>

      {composite.length > 0 && (
        <section className="proof-groups">
          <h3>组合款（含 shared.* 共享小图形）</h3>
          <div className="proof-row">
            <div className="row-label"><code>combo</code></div>
            <div className="row-cards">
              {composite.map(({ inst, idx }) => (
                <InstanceCard
                  key={inst.uid}
                  inst={inst}
                  index={idx}
                  total={instances.length}
                  actions={actions}
                  removedPartIds={removedPartIds}
                />
              ))}
            </div>
          </div>
        </section>
      )}

      <p className="board-foot">
        当前共 {instances.length} 枚实例；切换套装、调换顺序或删除任一枚，其余实例的图形与配色均不受影响——
        每枚的 gradient/mask id 都在独立命名空间内，配色覆盖按 uid + layer 存放。
      </p>
    </div>
  );
}
