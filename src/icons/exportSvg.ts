import { getIconDef } from './sets';
import { geometryFingerprint, gradientVector, resolveIcon } from './resolve';
import type { ColorOverrides, SetId, Theme } from './types';

export interface ExportInstance {
  uid: string;
  setId: SetId;
  iconName: string;
  size: number;
  overrides: ColorOverrides;
}

export interface ExportOptions {
  theme: Theme;
  removedPartIds?: ReadonlySet<string>;
  /** 每个图标下方标注套装/名称，方便同事确认 */
  withLabels?: boolean;
  perRow?: number;
}

interface ManifestLayer {
  layerId: string;
  partId: string;
  d: string | null;
  cutout: boolean;
  effectiveColor: string | null;
  source: string;
  sourceDetail: string;
}

interface ManifestInstance {
  uid: string;
  setId: SetId;
  iconName: string;
  label: string;
  size: number;
  namespace: string;
  geometryFingerprint: string | null;
  cutoutLayerIds: string[];
  overrides: ColorOverrides;
  layers: ManifestLayer[];
  gradients: {
    id: string;
    angle: number;
    fromColor: string;
    toColor: string;
    vector: ReturnType<typeof gradientVector>;
  }[];
  missingPartIds: string[];
}

export interface ExportManifest {
  format: 'icon-proof/1';
  exportedAt: string;
  theme: Theme;
  instances: ManifestInstance[];
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const PAD = 24;
const GAP = 20;
const ROW_GAP = 28;
const LABEL_H = 18;
const LABEL_FONT = 11;

/** 标签文字宽度的保守估计（system-ui 11px，按最宽的小写字符取值），避免标签超出列宽互相重叠 */
function labelWidth(text: string): number {
  return Math.ceil(text.length * 7.2 + 10);
}

/**
 * 生成完全自包含的 SVG 样稿字符串：
 * - 每枚图标是独立嵌套 <svg>，gradient/mask id 带确定性命名空间
 * - path 数据、颜色、渐变停靠色全部内联，不依赖任何外部样式表
 * - <metadata> 内嵌结构化清单，重新打开时逐项复检
 */
export function buildStandaloneSvg(instances: ExportInstance[], opts: ExportOptions): string {
  const { theme, removedPartIds = new Set(), withLabels = true, perRow = 6 } = opts;
  const manifest: ExportManifest = {
    format: 'icon-proof/1',
    exportedAt: new Date().toISOString(),
    theme,
    instances: [],
  };

  const rows: ExportInstance[][] = [];
  for (let i = 0; i < instances.length; i += perRow) {
    rows.push(instances.slice(i, i + perRow));
  }

  const labelH = withLabels ? LABEL_H : 0;
  // 行高 = 最高图标 + 标签区；行与行之间另加 ROW_GAP，标签不会侵入下一行
  const rowHeight = (row: ExportInstance[]) =>
    Math.max(...row.map((i) => i.size)) + labelH;
  // 列宽同时容纳图标和标签文字，保证标签与图标上下对齐、绝不重叠
  const cellWidth = (inst: ExportInstance) => {
    const def = getIconDef(inst.setId, inst.iconName);
    const text = def ? `${def.setId}/${def.name}` : `${inst.setId}/${inst.iconName}`;
    return withLabels ? Math.max(inst.size, labelWidth(text)) : inst.size;
  };
  const rowCell = (row: ExportInstance[]) => Math.max(...row.map(cellWidth));
  const rowWidth = (row: ExportInstance[]) => {
    const cell = rowCell(row);
    return row.length * cell + GAP * (row.length - 1);
  };
  const width = PAD * 2 + Math.max(...rows.map(rowWidth), 0);
  const height = PAD * 2 + rows.reduce((sum, r) => sum + rowHeight(r), 0) + ROW_GAP * (rows.length - 1);

  const bg = theme === 'dark' ? '#1c1917' : '#ffffff';
  const textColor = theme === 'dark' ? '#e7e5e4' : '#1c1917';

  const parts: string[] = [];
  let yCursor = PAD;

  rows.forEach((row) => {
    let xCursor = PAD;
    const h = rowHeight(row);
    const cell = rowCell(row);
    row.forEach((inst) => {
      const def = getIconDef(inst.setId, inst.iconName);
      const namespace = `exp-${inst.uid}`.replace(/[^a-zA-Z0-9_-]/g, '_');
      // 图标在统一列宽内水平居中
      const iconX = xCursor + (cell - inst.size) / 2;

      if (!def) {
        manifest.instances.push({
          uid: inst.uid,
          setId: inst.setId,
          iconName: inst.iconName,
          label: '未知图标',
          size: inst.size,
          namespace,
          geometryFingerprint: null,
          cutoutLayerIds: [],
          overrides: inst.overrides,
          layers: [],
          gradients: [],
          missingPartIds: [],
        });
        parts.push(
          `<svg x="${iconX}" y="${yCursor}" width="${inst.size}" height="${inst.size}" viewBox="0 0 24 24" data-uid="${xmlEscape(inst.uid)}" data-broken="def-not-found"><rect x="1" y="1" width="22" height="22" fill="none" stroke="${textColor}" stroke-dasharray="3 2"/></svg>`,
        );
        xCursor += cell + GAP;
        return;
      }

      const resolved = resolveIcon(def, theme, inst.overrides, removedPartIds);
      const cutLayers = resolved.layers.filter((l) => l.cutout && l.d !== null);
      const maskId = `${namespace}-mask`;

      const defs: string[] = [];
      for (const g of resolved.gradients) {
        const stops = g.stops
          .map((s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`)
          .join('');
        defs.push(
          `<linearGradient id="${namespace}-${g.defId}" x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}">${stops}</linearGradient>`,
        );
      }
      if (cutLayers.length > 0) {
        const cuts = cutLayers.map((l) => `<path d="${xmlEscape(l.d ?? '')}" fill="#000"/>`).join('');
        defs.push(
          `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect x="0" y="0" width="24" height="24" fill="#fff"/>${cuts}</mask>`,
        );
      }

      const body: string[] = [];
      for (const layer of resolved.layers) {
        if (layer.d === null) {
          body.push(
            `<rect x="1" y="1" width="22" height="22" fill="none" stroke="${textColor}" stroke-dasharray="3 2" opacity="0.7" data-missing-part="${xmlEscape(layer.partId)}"/>`,
          );
          continue;
        }
        if (layer.cutout) continue; // 镂空已进 mask
        let color = layer.color ?? 'transparent';
        if (color.startsWith('url(#')) color = `url(#${namespace}-${color.slice(5)}`;
        body.push(
          `<path d="${xmlEscape(layer.d)}" fill="${color}" ${cutLayers.length ? `mask="url(#${maskId})"` : ''} data-layer="${xmlEscape(layer.layerId)}" data-part="${xmlEscape(layer.partId)}"/>`,
        );
      }

      parts.push(
        `<svg x="${iconX}" y="${yCursor}" width="${inst.size}" height="${inst.size}" viewBox="0 0 24 24" data-uid="${xmlEscape(inst.uid)}" data-icon-set="${inst.setId}" data-icon-name="${xmlEscape(inst.iconName)}"><defs>${defs.join('')}</defs>${body.join('')}</svg>`,
      );

      if (withLabels) {
        parts.push(
          `<text x="${xCursor + cell / 2}" y="${yCursor + inst.size + 13}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${LABEL_FONT}" fill="${textColor}">${xmlEscape(`${def.setId}/${def.name}`)}</text>`,
        );
      }

      manifest.instances.push({
        uid: inst.uid,
        setId: inst.setId,
        iconName: inst.iconName,
        label: def.label,
        size: inst.size,
        namespace,
        geometryFingerprint: geometryFingerprint(def),
        cutoutLayerIds: resolved.cutoutLayerIds,
        overrides: { ...inst.overrides },
        layers: resolved.layers.map((l) => ({
          layerId: l.layerId,
          partId: l.partId,
          d: l.d,
          cutout: l.cutout,
          effectiveColor: l.color,
          source: l.source,
          sourceDetail: l.sourceDetail,
        })),
        gradients: def.gradients.map((g) => {
          const colors = resolved.gradients.find((rg) => rg.defId === g.id)!;
          return {
            id: g.id,
            angle: g.angle,
            fromColor: colors.stops[0].color,
            toColor: colors.stops[1].color,
            vector: gradientVector(g.angle),
          };
        }),
        missingPartIds: [...resolved.missingPartIds],
      });

      xCursor += cell + GAP;
    });
    yCursor += h + ROW_GAP;
  });

  const metadata = `<metadata id="icon-proof-manifest">${xmlEscape(JSON.stringify(manifest))}</metadata>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${bg}"/>` +
    metadata +
    parts.join('') +
    `</svg>`
  );
}

export function downloadSvg(svgText: string, filename: string): void {
  const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
