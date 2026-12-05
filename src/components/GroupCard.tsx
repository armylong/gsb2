import { memo } from 'react';
import type { Group, ProfileId, WideSpec, NarrowSpec } from '../types';
import { wideRenderPhotos, resolveWideCover } from '../lib/model';
import { PhotoBlock } from './PhotoBlock';
import { GripIcon, LockIcon, ChevronUpIcon, ChevronDownIcon } from './icons';

export interface GroupCardProps {
  profileId: ProfileId;
  group: Group;
  spec: WideSpec | NarrowSpec;
  index: number;
  total: number;
  selected: boolean;
  flash: boolean;
  dimmed: boolean;
  ghost?: boolean;
  movedDelta?: number | null;
  cardRef?: (el: HTMLElement | null) => void;
  onSelect?: (groupId: string, profileId: ProfileId) => void;
  onHeaderPointerDown?: (e: React.PointerEvent<HTMLElement>, groupId: string) => void;
  onMoveAdjacent?: (groupId: string, dir: -1 | 1) => void;
  onSpanStep?: (groupId: string, delta: number) => void;
}

export const GroupCard = memo(function GroupCard({
  profileId,
  group,
  spec,
  index,
  total,
  selected,
  flash,
  dimmed,
  ghost = false,
  movedDelta,
  cardRef,
  onSelect,
  onHeaderPointerDown,
  onMoveAdjacent,
  onSpanStep,
}: GroupCardProps) {
  const pinned = profileId === 'wide' && Boolean(group.lockedCoverPhotoId);
  const isWide = profileId === 'wide';
  const wideSpec = spec as WideSpec;
  const narrowSpec = spec as NarrowSpec;

  const photos = isWide ? wideRenderPhotos(group, wideSpec) : group.photos;
  const coverId = isWide ? resolveWideCover(group, wideSpec)?.id : group.photos[0]?.id;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    // 只有卡片自身(而非内部控件)聚焦时处理 Enter/Space, 避免和按钮重复
    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      onSelect?.(group.id, profileId);
      return;
    }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      onMoveAdjacent?.(group.id, e.key === 'ArrowUp' ? -1 : 1);
      return;
    }
    if (isWide && (e.key === '+' || e.key === '=')) {
      e.preventDefault();
      onSpanStep?.(group.id, 1);
    } else if (isWide && (e.key === '-' || e.key === '_')) {
      e.preventDefault();
      onSpanStep?.(group.id, -1);
    }
  };

  const classes = [
    'group-card',
    selected ? 'is-selected' : '',
    flash ? 'is-flash' : '',
    dimmed ? 'is-dragging-source' : '',
    ghost ? 'group-card--ghost' : '',
    pinned ? 'group-card--pinned' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section
      ref={cardRef}
      className={classes}
      data-slot-group={group.id}
      data-group-id={group.id}
      data-profile={profileId}
      tabIndex={ghost ? -1 : 0}
      role="listitem"
      aria-label={`${group.title} 组, 第 ${index + 1} 位共 ${total} 组${pinned ? '，含锁定封面' : ''}`}
      aria-current={selected ? 'true' : undefined}
      data-focus-key={ghost ? undefined : `card:${profileId}:${group.id}`}
      data-focus-label={ghost ? undefined : `${isWide ? '宽屏' : '窄屏'} ·《${group.title}》组卡片`}
      onClick={() => onSelect?.(group.id, profileId)}
      onKeyDown={handleKeyDown}
    >
      <header
        className="group-card__header"
        onPointerDown={ghost ? undefined : (e) => onHeaderPointerDown?.(e, group.id)}
      >
        <span className="group-card__grip" aria-hidden="true" title="按住拖动整组">
          <GripIcon size={16} />
        </span>
        <div className="group-card__heading">
          <h3 className="group-card__title">
            《{group.title}》
            {pinned && (
              <span className="lock-badge" title="锁定封面: 固定在宽屏首位, 不可改选/拆组">
                <LockIcon size={12} />
                锁定封面
              </span>
            )}
          </h3>
          <p className="group-card__meta">
            <span>{group.photos.length} 张</span>
            <span className="dot">·</span>
            <span>第 {index + 1} / {total} 位</span>
            {typeof movedDelta === 'number' && movedDelta !== 0 && (
              <span className={`move-badge ${movedDelta > 0 ? 'move-badge--down' : 'move-badge--up'}`}>
                较共同布局{movedDelta > 0 ? `下移 ${movedDelta} 位` : `上移 ${-movedDelta} 位`}
              </span>
            )}
          </p>
        </div>
        {!ghost && (
          <div className="group-card__actions" data-no-drag>
            <button
              type="button"
              className="icon-btn"
              aria-label={`将《${group.title}》上移一个相邻位置`}
              title="上移一位 (Alt+↑)"
              disabled={index <= 0 || pinned}
              data-focus-key={`move-up:${profileId}:${group.id}`}
              data-focus-label={`${isWide ? '宽屏' : '窄屏'} ·《${group.title}》上移`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onMoveAdjacent?.(group.id, -1);
              }}
            >
              <ChevronUpIcon size={16} />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={`将《${group.title}》下移一个相邻位置`}
              title="下移一位 (Alt+↓)"
              disabled={index >= total - 1 || pinned}
              data-focus-key={`move-down:${profileId}:${group.id}`}
              data-focus-label={`${isWide ? '宽屏' : '窄屏'} ·《${group.title}》下移`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onMoveAdjacent?.(group.id, 1);
              }}
            >
              <ChevronDownIcon size={16} />
            </button>
          </div>
        )}
      </header>

      <div
        className={`photo-grid ${isWide ? 'photo-grid--wide' : `photo-grid--narrow photo-grid--cols-${narrowSpec.layout === 'stack' ? 1 : narrowSpec.layout === 'grid2' ? 2 : 3}`}`}
        role="img"
        aria-label={`${group.title} 的${isWide ? '宽屏十二栅格' : '窄屏'}占位预览`}
      >
        {photos.map((p) => {
          const isCover = p.id === coverId;
          const role: 'cover' | 'thumb' = isWide && wideSpec.mode !== 'thumb-grid' && isCover ? 'cover' : 'thumb';
          const span = isWide
            ? wideSpec.mode === 'thumb-grid'
              ? wideSpec.thumbSpan
              : isCover
                ? wideSpec.coverSpan
                : wideSpec.thumbSpan
            : 1;
          const big = role === 'cover' || (!isWide && narrowSpec.layout === 'stack');
          return (
            <PhotoBlock
              key={p.id}
              photo={p}
              span={span}
              role={role}
              size={big ? 'cover' : 'thumb'}
              locked={group.lockedCoverPhotoId === p.id}
              ghost={ghost}
              focusKey={ghost ? undefined : `block:${profileId}:${group.id}:${p.id}`}
              focusLabel={ghost ? undefined : `${isWide ? '宽屏' : '窄屏'} ·《${group.title}》色块 ${String(p.no).padStart(2, '0')}`}
            />
          );
        })}
      </div>
    </section>
  );
});
