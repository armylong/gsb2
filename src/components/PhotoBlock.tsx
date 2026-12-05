import { memo } from 'react';
import type { Photo } from '../types';
import { LockIcon } from './icons';

interface PhotoBlockProps {
  photo: Photo;
  /** 12 栅格中的跨列数; 窄屏网格里传 1 */
  span: number;
  /** 视觉角色 */
  role?: 'cover' | 'thumb';
  /** 锁定封面标记 */
  locked?: boolean;
  /** 拖拽浮层里使用(禁用一切交互) */
  ghost?: boolean;
  /** 高度档位, 用于封面/小图的视觉差异 */
  size?: 'cover' | 'thumb';
  focusKey?: string;
  focusLabel?: string;
}

/** 带编号的色块样图: 颜色 + 大号编号 + 共同标题 */
export const PhotoBlock = memo(function PhotoBlock({
  photo,
  span,
  role = 'thumb',
  locked = false,
  ghost = false,
  size = 'thumb',
  focusKey,
  focusLabel,
}: PhotoBlockProps) {
  const classes = [
    'photo-block',
    role === 'cover' ? 'photo-block--cover' : 'photo-block--thumb',
    size === 'cover' ? 'photo-block--lg' : '',
    ghost ? 'photo-block--ghost' : '',
  ]
    .filter(Boolean)
    .join(' ');

  // 跨列越宽的块给更高的版面; 窄屏单列纵排时也有足够高度
  const minHeight = size === 'cover' ? 92 + span * 6 : 62 + span * 5;

  return (
    <div
      className={classes}
      style={{
        gridColumn: `span ${span} / span ${span}`,
        minHeight,
        background: `linear-gradient(155deg, ${photo.color} 0%, ${shade(photo.color, -22)} 100%)`,
      }}
      data-photo-id={photo.id}
      data-span={span}
      data-focus-key={focusKey}
      data-focus-label={focusLabel}
      aria-label={`${photo.title} 编号 ${String(photo.no).padStart(2, '0')}${locked ? '，锁定封面' : ''}`}
    >
      <span className="photo-block__no">{String(photo.no).padStart(2, '0')}</span>
      {locked && (
        <span className="photo-block__lock" title="锁定封面">
          <LockIcon size={12} />
        </span>
      )}
      <span className="photo-block__title">{photo.title}</span>
      {role === 'cover' && <span className="photo-block__role">封面</span>}
    </div>
  );
});

/** 把 hex 颜色调亮/调暗 amount(-100..100) */
export function shade(hex: string, amount: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const num = parseInt(m[1], 16);
  const ch = [(num >> 16) & 255, (num >> 8) & 255, num & 255].map((c) => {
    const next = amount >= 0 ? c + (255 - c) * (amount / 100) : c * (1 + amount / 100);
    return Math.round(clampByte(next));
  });
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, v));
}
