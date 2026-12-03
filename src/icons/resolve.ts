import { getPart } from './geometry';
import { iconSets } from './sets';
import type {
  ColorOverrides,
  GradientDef,
  IconDef,
  IconManifest,
  ResolvedGradient,
  ResolvedIcon,
  ResolvedLayer,
  SetId,
  Theme,
} from './types';

/** 渐变方向角 -> x1/y1/x2/y2（百分比字符串） */
export function gradientVector(angle: number) {
  const rad = ((angle - 90) * Math.PI) / 180;
  const x2 = (Math.cos(rad) * 0.5 + 0.5) * 100;
  const y2 = (Math.sin(rad) * 0.5 + 0.5) * 100;
  return {
    x1: `${(100 - x2).toFixed(2)}%`,
    y1: `${(100 - y2).toFixed(2)}%`,
    x2: `${x2.toFixed(2)}%`,
    y2: `${y2.toFixed(2)}%`,
  };
}

export function roleColor(setId: SetId, role: 'primary' | 'secondary' | 'muted', theme: Theme): string {
  return iconSets[setId].palette[role][theme];
}

function resolveGradient(
  setId: SetId,
  def: GradientDef,
  theme: Theme,
): ResolvedGradient {
  const vec = gradientVector(def.angle);
  return {
    defId: def.id,
    ...vec,
    stops: [
      { offset: '0%', color: roleColor(setId, def.fromRole, theme), role: def.fromRole },
      { offset: '100%', color: roleColor(setId, def.toRole, theme), role: def.toRole },
    ],
  };
}

/**
 * 把图标定义 + 实例覆盖 + 当前主题解析成最终渲染信息。
 * 这是唯一的颜色决策点：React 组件、独立 SVG 导出、复检都走这里。
 * 注意部件缺失只记录在 missingPartIds 里，不抛错，用于「缺料」演示。
 */
export function resolveIcon(
  def: IconDef,
  theme: Theme,
  overrides: ColorOverrides = {},
  /** 注入一个「已删除部件」集合，模拟缺料；正常使用留空 */
  removedPartIds: ReadonlySet<string> = new Set(),
): ResolvedIcon {
  const missingPartIds: string[] = [];

  const layers: ResolvedLayer[] = def.layers.map((layer) => {
    const part = getPart(layer.partId);
    const missing = !part || removedPartIds.has(layer.partId);
    if (missing && !missingPartIds.includes(layer.partId)) missingPartIds.push(layer.partId);

    if (layer.cutout) {
      return {
        layerId: layer.id,
        partId: layer.partId,
        d: missing ? null : part!.d,
        cutout: true,
        color: null,
        source: 'cutout',
        sourceDetail: '镂空蒙版（白色 mask，不填充）',
        note: layer.note,
      };
    }

    const override = overrides[layer.id];
    if (override) {
      return {
        layerId: layer.id,
        partId: layer.partId,
        d: missing ? null : part!.d,
        cutout: false,
        color: override,
        source: 'override',
        sourceDetail: `实例覆盖（layer "${layer.id}" 固定色，不随主题变化）`,
        note: layer.note,
      };
    }

    if (layer.fill.kind === 'gradient') {
      const gradRef = layer.fill;
      const g = def.gradients.find((x) => x.id === gradRef.gradientId)!;
      return {
        layerId: layer.id,
        partId: layer.partId,
        d: missing ? null : part!.d,
        cutout: false,
        color: `url(#${g.id})`,
        source: 'gradient',
        sourceDetail: `渐变 ${g.id}：${g.fromRole} → ${g.toRole}（${g.angle}°）`,
        note: layer.note,
      };
    }

    const c = roleColor(def.setId, layer.fill.role, theme);
    return {
      layerId: layer.id,
      partId: layer.partId,
      d: missing ? null : part!.d,
      cutout: false,
      color: c,
      source: 'role',
      sourceDetail: `套装默认色 ${layer.fill.role}（${theme === 'light' ? '浅色' : '深色'}区）`,
      note: layer.note,
    };
  });

  return {
    setId: def.setId,
    iconName: def.name,
    label: def.label,
    layers,
    gradients: def.gradients.map((g) => resolveGradient(def.setId, g, theme)),
    cutoutLayerIds: [...def.cutoutLayerIds],
    missingPartIds,
  };
}

/** 生成依赖清单：这一枚实际依赖了哪些图形部件与颜色，缺一块都列出来 */
export function buildManifest(
  def: IconDef,
  theme: Theme,
  overrides: ColorOverrides = {},
  removedPartIds: ReadonlySet<string> = new Set(),
): IconManifest {
  const resolved = resolveIcon(def, theme, overrides, removedPartIds);
  return {
    setId: def.setId,
    iconName: def.name,
    label: def.label,
    partDependencies: resolved.layers.map((l) => ({
      partId: l.partId,
      layerId: l.layerId,
      found: l.d !== null,
      note: l.note,
    })),
    colorDependencies: resolved.layers.map((l) => ({
      layerId: l.layerId,
      effectiveColor: l.color,
      source: l.source,
      sourceDetail: l.sourceDetail,
    })),
    gradients: def.gradients.map((g) => ({ ...g })),
    cutouts: [...resolved.cutoutLayerIds],
    missingPartIds: resolved.missingPartIds,
  };
}

/** 几何指纹：按 layer 顺序拼接归一化空白后的 path 数据，用于复检比对 */
export function geometryFingerprint(def: IconDef): string {
  return def.layers
    .map((l) => {
      const part = getPart(l.partId);
      const d = part ? part.d.replace(/\s+/g, ' ').trim() : '__MISSING__';
      return `${l.id}:${l.partId}:${l.cutout ? 'cut' : 'fill'}:${d}`;
    })
    .join('|');
}

export function resolveGradientColors(def: IconDef, theme: Theme) {
  const map = new Map<string, { from: string; to: string }>();
  for (const g of def.gradients) {
    map.set(g.id, {
      from: roleColor(def.setId, g.fromRole, theme),
      to: roleColor(def.setId, g.toRole, theme),
    });
  }
  return map;
}
