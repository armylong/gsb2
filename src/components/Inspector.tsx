import type { ExhibitionState, ProfileId, WideMode, NarrowLayout, Group } from '../types';
import { SPAN_LIMITS } from '../types';
import { getGroup, resolveWideCover, wideModeLabel, narrowLayoutLabel } from '../lib/model';
import {
  PlusIcon,
  TrashIcon,
  LockIcon,
  UnlockIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  CheckIcon,
  WarnIcon,
  KeyboardIcon,
} from './icons';

export interface InspectorActions {
  onRename: (groupId: string, title: string) => void;
  onAddPhoto: (groupId: string) => void;
  onRemovePhoto: (groupId: string, photoId: string) => void;
  onWidePatch: (groupId: string, patch: Partial<import('../types').WideSpec>) => void;
  onNarrowPatch: (groupId: string, patch: Partial<import('../types').NarrowSpec>) => void;
  onSetCover: (groupId: string, photoId: string) => void;
  onRelock: (groupId: string, photoId: string) => void;
  onUnlock: (groupId: string) => void;
  onMoveAdjacent: (profileId: ProfileId, groupId: string, dir: -1 | 1) => void;
  onSelectGroup: (groupId: string) => void;
}

interface InspectorProps {
  state: ExhibitionState;
  selectedGroupId: string | null;
  editProfile: ProfileId;
  onEditProfileChange: (p: ProfileId) => void;
  actions: InspectorActions;
}

const WIDE_MODES: { id: WideMode; label: string; hint: string }[] = [
  { id: 'cover-strip', label: '封面+小图', hint: '一张大封面 + 其余小图' },
  { id: 'thumb-grid', label: '全小图组', hint: '所有图等宽列排布' },
  { id: 'hero', label: '通栏封面', hint: '封面占整行, 小图在下' },
];

const NARROW_LAYOUTS: { id: NarrowLayout; label: string }[] = [
  { id: 'stack', label: '纵排' },
  { id: 'grid2', label: '双列' },
  { id: 'grid3', label: '三列' },
];

export function Inspector({ state, selectedGroupId, editProfile, onEditProfileChange, actions }: InspectorProps) {
  const group = selectedGroupId ? getGroup(state, selectedGroupId) : undefined;

  return (
    <div className="inspector">
      <div className="profile-switch" role="tablist" aria-label="编辑哪个尺寸的版面">
        {(['wide', 'narrow'] as ProfileId[]).map((p) => (
          <button
            key={p}
            type="button"
            role="tab"
            aria-selected={editProfile === p}
            className={`profile-switch__btn ${editProfile === p ? 'is-active' : ''}`}
            onClick={() => onEditProfileChange(p)}
            data-focus-key={`edit-profile-tab:${p}`}
            data-focus-label={`切换编辑${p === 'wide' ? '宽屏' : '窄屏'}版面`}
          >
            {p === 'wide' ? '宽屏摆法' : '窄屏摆法'}
          </button>
        ))}
      </div>

      {!group ? (
        <EmptySelection state={state} onSelect={actions.onSelectGroup} />
      ) : (
        <GroupInspector
          key={group.id}
          state={state}
          group={group}
          editProfile={editProfile}
          actions={actions}
        />
      )}

      <div className="keyboard-hint">
        <KeyboardIcon size={15} />
        <div>
          <p><kbd>Alt</kbd> + <kbd>↑</kbd>/<kbd>↓</kbd> 把整组移到相邻位置</p>
          <p>卡片聚焦时 <kbd>+</kbd>/<kbd>−</kbd> 调整封面列宽 · <kbd>Ctrl</kbd>+<kbd>Z</kbd> 撤销</p>
        </div>
      </div>
    </div>
  );
}

function EmptySelection({ state, onSelect }: { state: ExhibitionState; onSelect: (id: string) => void }) {
  return (
    <div className="inspector-empty">
      <p className="inspector-empty__title">未选择组</p>
      <p className="inspector-empty__desc">
        在任意一侧预览中点选一个组, 两边会同步定位; 也可以从下面的组列表选择。
      </p>
      <ul className="group-quick-list">
        {state.groups.map((g) => (
          <li key={g.id}>
            <button type="button" className="group-quick-item" onClick={() => onSelect(g.id)}>
              <span className="group-quick-swatches" aria-hidden="true">
                {g.photos.slice(0, 4).map((p) => (
                  <i key={p.id} style={{ background: p.color }} />
                ))}
              </span>
              <span className="group-quick-name">《{g.title}》</span>
              <span className="group-quick-count">{g.photos.length} 张</span>
              {g.lockedCoverPhotoId && <LockIcon size={13} className="group-quick-lock" />}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GroupInspector({
  state,
  group,
  editProfile,
  actions,
}: {
  state: ExhibitionState;
  group: Group;
  editProfile: ProfileId;
  actions: InspectorActions;
}) {
  const profile = state[editProfile];
  const position = profile.order.indexOf(group.id);
  const total = profile.order.length;
  const pinned = editProfile === 'wide' && Boolean(group.lockedCoverPhotoId);
  const wideSpec = state.wide.specs[group.id];
  const narrowSpec = state.narrow.specs[group.id];

  const lockedPhotoMissing =
    editProfile === 'wide' && Boolean(group.lockedCoverPhotoId) && !group.photos.some((p) => p.id === group.lockedCoverPhotoId);
  const coverMissing =
    editProfile === 'wide' &&
    Boolean(wideSpec?.coverPhotoId) &&
    !group.photos.some((p) => p.id === wideSpec.coverPhotoId);

  return (
    <div className="group-inspector">
      <label className="field">
        <span className="field__label">组标题(组内图片共用)</span>
        <input
          type="text"
          className="text-input"
          defaultValue={group.title}
          key={group.id + group.title}
          aria-label="组标题"
          data-focus-key={`title-input:${group.id}`}
          data-focus-label={`编辑《${group.title}》组标题`}
          onBlur={(e) => {
            if (e.target.value.trim() !== group.title) actions.onRename(group.id, e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      </label>

      <div className="order-box">
        <div className="order-box__info">
          <span className="field__label">{editProfile === 'wide' ? '宽屏' : '窄屏'}中的顺序</span>
          <strong>第 {position + 1} / {total} 位</strong>
          {profile.orderCustomized && state.commonOrder.indexOf(group.id) !== position && (
            <span className="tiny-tag tiny-tag--diff">已临时改组</span>
          )}
        </div>
        <div className="order-box__btns">
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            disabled={position <= 0 || pinned}
            onClick={() => actions.onMoveAdjacent(editProfile, group.id, -1)}
            data-focus-key={`inspect-move-up:${editProfile}:${group.id}`}
          >
            <ChevronUpIcon size={14} /> 上移相邻位
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            disabled={position >= total - 1 || pinned}
            onClick={() => actions.onMoveAdjacent(editProfile, group.id, 1)}
            data-focus-key={`inspect-move-down:${editProfile}:${group.id}`}
          >
            <ChevronDownIcon size={14} /> 下移相邻位
          </button>
        </div>
        {pinned && (
          <p className="inline-note inline-note--lock">
            <LockIcon size={13} /> 锁定封面组固定在宽屏首位, 整组不可拖动或越过; 其他组拖到最前会吸附到它之后。
          </p>
        )}
      </div>

      {editProfile === 'wide' && wideSpec && (
        <WideEditor
          group={group}
          spec={wideSpec}
          lockedPhotoMissing={Boolean(lockedPhotoMissing)}
          coverMissing={Boolean(coverMissing)}
          actions={actions}
        />
      )}

      {editProfile === 'narrow' && narrowSpec && (
        <div className="editor-block">
          <span className="field__label">窄屏排列方式(默认按设定浏览顺序)</span>
          <div className="segmented segmented--3" role="radiogroup" aria-label="窄屏排列方式">
            {NARROW_LAYOUTS.map((l) => (
              <button
                key={l.id}
                type="button"
                role="radio"
                aria-checked={narrowSpec.layout === l.id}
                className={`segmented__item ${narrowSpec.layout === l.id ? 'is-active' : ''}`}
                onClick={() => actions.onNarrowPatch(group.id, { layout: l.id })}
                data-focus-key={`narrow-layout:${group.id}:${l.id}`}
              >
                <LayoutGlyph layout={l.id} />
                {l.label}
              </button>
            ))}
          </div>
          <p className="field__hint">
            当前: {narrowLayoutLabel(narrowSpec.layout)}; 公共组增删图片后仍按组内编号顺序自动重排。
          </p>
        </div>
      )}

      <PhotoManager group={group} editProfile={editProfile} actions={actions} />
    </div>
  );
}

function WideEditor({
  group,
  spec,
  lockedPhotoMissing,
  coverMissing,
  actions,
}: {
  group: Group;
  spec: import('../types').WideSpec;
  lockedPhotoMissing: boolean;
  coverMissing: boolean;
  actions: InspectorActions;
}) {
  const cover = resolveWideCover(group, spec);
  const coverDisabled = spec.mode === 'thumb-grid';

  return (
    <div className="editor-block">
      <span className="field__label">宽屏摆法</span>
      <div className="segmented segmented--3" role="radiogroup" aria-label="宽屏摆法模式">
        {WIDE_MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={spec.mode === m.id}
            className={`segmented__item ${spec.mode === m.id ? 'is-active' : ''}`}
            title={m.hint}
            onClick={() => actions.onWidePatch(group.id, { mode: m.id })}
            data-focus-key={`wide-mode:${group.id}:${m.id}`}
          >
            {m.label}
          </button>
        ))}
      </div>

      <SliderRow
        label="封面占列"
        value={spec.coverSpan}
        min={SPAN_LIMITS.cover.min}
        max={SPAN_LIMITS.cover.max}
        disabled={coverDisabled}
        unit="列 / 12"
        focusKey={`cover-span-slider:${group.id}`}
        focusLabel={`《${group.title}》封面占列滑块`}
        onChange={(v) => actions.onWidePatch(group.id, { coverSpan: v })}
      />
      <SliderRow
        label="小图占列"
        value={spec.thumbSpan}
        min={SPAN_LIMITS.thumb.min}
        max={SPAN_LIMITS.thumb.max}
        unit="列 / 12"
        focusKey={`thumb-span-slider:${group.id}`}
        focusLabel={`《${group.title}》小图占列滑块`}
        onChange={(v) => actions.onWidePatch(group.id, { thumbSpan: v })}
      />
      <p className="field__hint">
        当前模式「{wideModeLabel(spec.mode)}」{cover ? `, 封面为 #${String(cover.no).padStart(2, '0')}` : ''};
        滑块与卡片聚焦时的 <kbd>+</kbd>/<kbd>−</kbd> 等效。
      </p>

      {(lockedPhotoMissing || coverMissing) && (
        <div className="repair-box" role="alert">
          <p className="repair-box__title">
            <WarnIcon size={15} /> 封面引用已失效, 需要人工核对
          </p>
          <p className="repair-box__desc">
            {lockedPhotoMissing
              ? '锁定封面照片已从公共组撤除, 宽屏固定封面位空缺。请选择一张现存图片重新锁定, 或解除锁定。'
              : '宽屏指定的封面照片已撤除。请重新选择封面。'}
          </p>
          <div className="repair-box__actions">
            {group.photos.map((p) => (
              <button
                key={p.id}
                type="button"
                className="btn btn--warn btn--sm"
                onClick={() => actions.onRelock(group.id, p.id)}
                data-focus-key={`repair-relock:${group.id}:${p.id}`}
              >
                用 #{String(p.no).padStart(2, '0')} 作为新锁定封面
              </button>
            ))}
            {group.lockedCoverPhotoId && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => actions.onUnlock(group.id)}>
                <UnlockIcon size={13} /> 解除锁定
              </button>
            )}
          </div>
        </div>
      )}

      {!lockedPhotoMissing && (
        <CoverPicker group={group} spec={spec} actions={actions} />
      )}
    </div>
  );
}

function CoverPicker({ group, spec, actions }: { group: Group; spec: import('../types').WideSpec; actions: InspectorActions }) {
  const locked = Boolean(group.lockedCoverPhotoId);
  const currentCoverId = spec.coverPhotoId ?? group.photos[0]?.id;
  return (
    <div className="cover-picker">
      <span className="field__label">设为封面(宽屏视觉重点)</span>
      <div className="cover-picker__list" role="radiogroup" aria-label="选择宽屏封面">
        {group.photos.map((p) => {
          const isCurrent = p.id === currentCoverId;
          const isLocked = group.lockedCoverPhotoId === p.id;
          const disabled = locked && !isLocked;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={isCurrent}
              disabled={disabled}
              className={`cover-choice ${isCurrent ? 'is-current' : ''} ${isLocked ? 'is-locked' : ''}`}
              onClick={() => actions.onSetCover(group.id, p.id)}
              data-focus-key={`cover-choice:${group.id}:${p.id}`}
              data-focus-label={`把 #${String(p.no).padStart(2, '0')} 设为《${group.title}》封面`}
              title={locked ? (isLocked ? '锁定封面, 不可改选' : '该组含锁定封面, 其他图不能设为封面') : `设为封面 #${String(p.no).padStart(2, '0')}`}
            >
              <i className="cover-choice__swatch" style={{ background: p.color }} />
              <span className="cover-choice__no">#{String(p.no).padStart(2, '0')}</span>
              {isLocked ? <LockIcon size={12} /> : isCurrent ? <CheckIcon size={13} /> : null}
            </button>
          );
        })}
      </div>
      {locked && <p className="inline-note inline-note--lock"><LockIcon size={12} /> 该组封面已锁定, 不能改选或从组中拆出。</p>}
    </div>
  );
}

function PhotoManager({ group, editProfile, actions }: { group: Group; editProfile: ProfileId; actions: InspectorActions }) {
  return (
    <div className="editor-block photo-manager">
      <div className="photo-manager__head">
        <span className="field__label">组内图片 · 公共浏览顺序({group.photos.length})</span>
        <button
          type="button"
          className="btn btn--primary btn--sm"
          onClick={() => actions.onAddPhoto(group.id)}
          data-focus-key={`add-photo:${group.id}`}
        >
          <PlusIcon size={14} /> 加一张同标题图
        </button>
      </div>
      <ul className="photo-rows">
        {group.photos.map((p) => {
          const isLocked = group.lockedCoverPhotoId === p.id;
          return (
            <li key={p.id} className="photo-row">
              <i className="photo-row__swatch" style={{ background: `linear-gradient(155deg, ${p.color}, ${p.color})` }}>
                <b>{String(p.no).padStart(2, '0')}</b>
              </i>
              <span className="photo-row__title">
                {p.title}
                {isLocked && <em className="photo-row__lock"><LockIcon size={11} /> 锁定封面</em>}
              </span>
              <button
                type="button"
                className="icon-btn icon-btn--danger"
                aria-label={`撤除 ${p.title} 编号 ${p.no} 的图片`}
                title={group.photos.length <= 1 ? '每组至少保留一张图' : '从公共组撤除这张图(两个尺寸都会受影响)'}
                disabled={group.photos.length <= 1}
                onClick={() => actions.onRemovePhoto(group.id, p.id)}
                data-focus-key={`remove-photo:${group.id}:${p.id}`}
              >
                <TrashIcon size={15} />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="field__hint">
        增删发生在公共组上; {editProfile === 'wide' ? '宽屏' : '窄屏'}的继承情况见「差异与继承」页签。
      </p>
    </div>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  unit,
  disabled,
  focusKey,
  focusLabel,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  disabled?: boolean;
  focusKey: string;
  focusLabel: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className={`slider-row ${disabled ? 'is-disabled' : ''}`}>
      <span className="slider-row__label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        data-focus-key={focusKey}
        data-focus-label={focusLabel}
        aria-valuetext={`${value} ${unit}`}
      />
      <span className="slider-row__value">{value}<small>{unit}</small></span>
    </label>
  );
}

function LayoutGlyph({ layout }: { layout: NarrowLayout }) {
  const cols = layout === 'stack' ? 1 : layout === 'grid2' ? 2 : 3;
  return (
    <span className={`layout-glyph layout-glyph--${layout}`} aria-hidden="true">
      {Array.from({ length: cols }).map((_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}
