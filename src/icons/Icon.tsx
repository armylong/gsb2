import { useId, useMemo } from 'react';
import { getIconDef } from './sets';
import { resolveIcon } from './resolve';
import { sanitizeId, useIconSettings, useIconTheme } from './context';
import type { ColorOverrides, IconInstance } from './types';

export interface IconProps {
  setId: IconInstance['setId'];
  iconName: string;
  size?: number;
  overrides?: ColorOverrides;
  /** 键盘/读屏需要的操作名；装饰性图标传 aria-hidden */
  label?: string;
  decorative?: boolean;
  /** 模拟缺料：这些部件 id 视为已删除 */
  removedPartIds?: ReadonlySet<string>;
  className?: string;
}

/**
 * 图标组件。
 * 所有 gradient/mask id 都在实例命名空间内生成，
 * 同页任意多枚实例（含同名不同套）互不串色、不串镂空。
 */
export function Icon({
  setId,
  iconName,
  size = 24,
  overrides = {},
  label,
  decorative = false,
  removedPartIds,
  className,
}: IconProps) {
  const reactId = useId();
  const settings = useIconSettings();
  const theme = useIconTheme();

  const def = getIconDef(setId, iconName);

  const namespace = settings.isolated
    ? `ic-${sanitizeId(reactId)}`
    : // 隔离关闭时退回写死命名空间：同页实例互相覆盖，刻意复现冲突 bug
      `ic-shared-${setId}-${iconName}`;

  const resolved = useMemo(
    () => (def ? resolveIcon(def, theme, overrides, removedPartIds) : null),
    [def, theme, overrides, removedPartIds],
  );

  if (!def || !resolved) {
    return (
      <span
        className={className}
        style={{
          display: 'inline-flex',
          width: size,
          height: size,
          alignItems: 'center',
          justifyContent: 'center',
          border: '1px dashed currentColor',
          fontSize: size * 0.6,
        }}
        aria-label={`未知图标：${setId}/${iconName}`}
      >
        ?
      </span>
    );
  }

  const fillLayers = resolved.layers.filter((l) => !l.cutout);
  const cutLayers = resolved.layers.filter((l) => l.cutout && l.d !== null);
  const maskId = `${namespace}-mask`;

  const scopedColor = (color: string | null): string | undefined => {
    if (color === null) return undefined;
    if (color.startsWith('url(#')) {
      return `url(#${namespace}-${color.slice(5)}`;
    }
    return color;
  };

  const ariaProps = decorative
    ? { 'aria-hidden': true as const, focusable: false }
    : { role: 'img' as const, 'aria-label': label ?? `${resolved.label}图标`, focusable: false };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={className}
      xmlns="http://www.w3.org/2000/svg"
      data-icon-set={setId}
      data-icon-name={iconName}
      data-namespace={namespace}
      {...ariaProps}
    >
      <defs>
        {resolved.gradients.map((g) => (
          <linearGradient
            key={g.defId}
            id={`${namespace}-${g.defId}`}
            x1={g.x1}
            y1={g.y1}
            x2={g.x2}
            y2={g.y2}
          >
            {g.stops.map((s) => (
              <stop key={s.offset} offset={s.offset} stopColor={s.color} />
            ))}
          </linearGradient>
        ))}
        {cutLayers.length > 0 && (
          <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
            <rect x="0" y="0" width="24" height="24" fill="#fff" />
            {cutLayers.map((l) => (
              <path key={l.layerId} d={l.d ?? ''} fill="#000" />
            ))}
          </mask>
        )}
      </defs>

      {resolved.missingPartIds.length > 0 && (
        <title>{`缺少部件：${resolved.missingPartIds.join('、')}`}</title>
      )}

      {/* 有镂空的填充层统一受 mask 约束 */}
      {fillLayers.map((l) =>
        l.d === null ? null : (
          <path
            key={l.layerId}
            d={l.d}
            fill={scopedColor(l.color) ?? 'transparent'}
            mask={cutLayers.length > 0 ? `url(#${maskId})` : undefined}
            data-layer={l.layerId}
            data-part={l.partId}
          />
        ),
      )}

      {/* 缺料占位：虚线框标出失效 layer 的位置 */}
      {resolved.layers
        .filter((l) => l.d === null)
        .map((l) => (
          <rect
            key={`missing-${l.layerId}`}
            x="1"
            y="1"
            width="22"
            height="22"
            fill="none"
            stroke="currentColor"
            strokeDasharray="3 2"
            opacity="0.6"
            data-missing-part={l.partId}
          />
        ))}
    </svg>
  );
}
