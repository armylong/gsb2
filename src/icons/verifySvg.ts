import { getPart } from './geometry';
import { getIconDef } from './sets';
import { resolveIcon } from './resolve';
import type { ExportManifest } from './exportSvg';
import type { ColorOverrides, Theme } from './types';

export type IssueLevel = 'broken' | 'mismatch' | 'ok';

export interface LayerIssue {
  layerId: string;
  partId: string;
  level: IssueLevel;
  message: string;
}

export interface InstanceReport {
  uid: string;
  setId: string;
  iconName: string;
  label: string;
  level: IssueLevel;
  issues: LayerIssue[];
  /** 样稿里实际渲染的嵌套 svg 节点，供并排视图直接挂载 */
  node: SVGSVGElement;
  summary: string;
}

export interface VerifyReport {
  hasManifest: boolean;
  theme: Theme | null;
  reports: InstanceReport[];
  fileLevelErrors: string[];
}

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/**
 * 解析并复检一份独立 SVG 样稿：
 * 1. metadata 清单是否存在、能否解析
 * 2. 每个图形引用（partId）在当前部件库中是否还找得到（失效引用）
 * 3. 样稿内 path 与当前定义的几何指纹是否一致（外观不一致）
 * 4. 镂空/渐变/实例配色是否与清单和当前解析结果对得上
 */
export function verifyStandaloneSvg(svgText: string): VerifyReport {
  const fileLevelErrors: string[] = [];
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    return {
      hasManifest: false,
      theme: null,
      reports: [],
      fileLevelErrors: ['SVG 解析失败，文件可能已损坏'],
    };
  }

  const root = doc.documentElement;
  const metaNode = doc.getElementById('icon-proof-manifest');
  let manifest: ExportManifest | null = null;
  if (metaNode?.textContent) {
    try {
      manifest = JSON.parse(metaNode.textContent) as ExportManifest;
      if (manifest.format !== 'icon-proof/1') {
        fileLevelErrors.push(`清单格式标记异常：${manifest.format}`);
      }
    } catch {
      fileLevelErrors.push('metadata 中的清单 JSON 无法解析');
    }
  } else {
    fileLevelErrors.push('未找到 icon-proof-manifest 清单：这不是本校样台导出的样稿，无法逐项复检');
  }

  const nested = Array.from(root.querySelectorAll('svg[data-uid]')) as SVGSVGElement[];
  if (nested.length === 0) fileLevelErrors.push('样稿中没有任何带 data-uid 的图标节点');

  const reports: InstanceReport[] = nested.map((node) => {
    const uid = node.dataset.uid ?? '(无 uid)';
    const entry = manifest?.instances.find((i) => i.uid === uid);
    const issues: LayerIssue[] = [];

    if (!entry) {
      return {
        uid,
        setId: node.dataset.iconSet ?? '?',
        iconName: node.dataset.iconName ?? '?',
        label: '清单中缺失该实例',
        level: 'broken',
        issues: [
          { layerId: '-', partId: '-', level: 'broken', message: '清单里找不到这一枚的记录' },
        ],
        node,
        summary: '清单缺失',
      };
    }

    const def = getIconDef(entry.setId, entry.iconName);
    if (!def) {
      issues.push({
        layerId: '-',
        partId: '-',
        level: 'broken',
        message: `套装/图标定义已不存在：${entry.setId}/${entry.iconName}`,
      });
    }

    const overrides: ColorOverrides = entry.overrides ?? {};
    const theme: Theme = manifest?.theme ?? 'light';
    const current = def ? resolveIcon(def, theme, overrides) : null;

    // 1) 图形引用是否失效
    for (const layer of entry.layers) {
      const part = getPart(layer.partId);
      if (!part) {
        issues.push({
          layerId: layer.layerId,
          partId: layer.partId,
          level: 'broken',
          message: `图形引用失效：部件 ${layer.partId} 在部件库中已不存在`,
        });
        continue;
      }

      // 镂空 layer 不产生填充 path，它的几何必须出现在 mask 里
      if (layer.cutout) {
        const maskPath = node.querySelector(`mask path[d]`);
        const maskPaths = Array.from(node.querySelectorAll('mask path'));
        const foundInMask = maskPaths.some(
          (mp) => norm(mp.getAttribute('d')) === norm(part.d),
        );
        if (!maskPath) {
          issues.push({
            layerId: layer.layerId,
            partId: layer.partId,
            level: 'broken',
            message: `镂空 layer ${layer.layerId} 在样稿 mask 中找不到几何，镂空已丢失`,
          });
        } else if (!foundInMask) {
          issues.push({
            layerId: layer.layerId,
            partId: layer.partId,
            level: 'mismatch',
            message: '镂空几何与当前定义不一致（镂空形状会不同）',
          });
        }
        continue;
      }

      const inSvg = node.querySelector(`path[data-part="${cssEscape(layer.partId)}"]`);
      const missingMark = node.querySelector(`rect[data-missing-part="${cssEscape(layer.partId)}"]`);
      if (!inSvg && !missingMark) {
        issues.push({
          layerId: layer.layerId,
          partId: layer.partId,
          level: 'broken',
          message: `样稿中找不到 layer ${layer.layerId} 的渲染节点`,
        });
        continue;
      }
      // 导出时已记录为缺料（部件在导出前就被移除）
      if (!inSvg && missingMark) {
        issues.push({
          layerId: layer.layerId,
          partId: layer.partId,
          level: 'broken',
          message: `样稿中标注为缺料：部件 ${layer.partId} 未能出样`,
        });
        continue;
      }
      if (inSvg) {
        // 2) 几何一致性
        if (norm(inSvg.getAttribute('d')) !== norm(part.d)) {
          issues.push({
            layerId: layer.layerId,
            partId: layer.partId,
            level: 'mismatch',
            message: 'path 几何与当前定义不一致（外观会不同）',
          });
        }
        // 3) 颜色一致性（与当前解析结果对照）
        const curLayer = current?.layers.find((l) => l.layerId === layer.layerId);
        const svgFill = inSvg.getAttribute('fill') ?? '';
        if (curLayer) {
          let expected = curLayer.color ?? '';
          if (expected.startsWith('url(#')) expected = `url(#${entry.namespace}-${expected.slice(5)}`;
          if (svgFill !== expected) {
            issues.push({
              layerId: layer.layerId,
              partId: layer.partId,
              level: 'mismatch',
              message: `配色不一致：样稿=${svgFill || '空'}，当前应生效=${expected || '空'}`,
            });
          }
        }
      }
    }

    // 4) 镂空与渐变结构检查
    for (const cutId of entry.cutoutLayerIds) {
      const mask = node.querySelector('mask');
      if (!mask) {
        issues.push({
          layerId: cutId,
          partId: entry.layers.find((l) => l.layerId === cutId)?.partId ?? '?',
          level: 'broken',
          message: `镂空 layer ${cutId} 缺少 mask 定义，镂空会丢失`,
        });
      }
    }
    for (const g of entry.gradients) {
      const grad = node.querySelector(`linearGradient[id$="${g.id}"]`);
      if (!grad) {
        issues.push({
          layerId: '-',
          partId: '-',
          level: 'broken',
          message: `渐变 ${g.id} 定义缺失`,
        });
      } else {
        const stops = grad.querySelectorAll('stop');
        const colors = Array.from(stops).map((s) => s.getAttribute('stop-color'));
        if (colors[0] !== g.fromColor || colors[1] !== g.toColor) {
          issues.push({
            layerId: '-',
            partId: '-',
            level: 'mismatch',
            message: `渐变 ${g.id} 停靠色与清单记录不符`,
          });
        }
      }
    }

    const level: IssueLevel = issues.some((i) => i.level === 'broken')
      ? 'broken'
      : issues.some((i) => i.level === 'mismatch')
        ? 'mismatch'
        : 'ok';

    return {
      uid,
      setId: entry.setId,
      iconName: entry.iconName,
      label: entry.label,
      level,
      issues,
      node,
      summary:
        level === 'ok'
          ? '图形、镂空、渐变、配色全部一致'
          : `${issues.filter((i) => i.level === 'broken').length} 处引用失效，${issues.filter((i) => i.level === 'mismatch').length} 处外观不一致`,
    };
  });

  return {
    hasManifest: manifest !== null,
    theme: manifest?.theme ?? null,
    reports,
    fileLevelErrors,
  };
}

function cssEscape(value: string): string {
  return value.replace(/(["\\])/g, '\\$1');
}

/** 演示用：把样稿文本里指定部件的 path 节点删掉并替换为缺料标记，模拟文件被改动 */
export function tamperSvg(svgText: string, partId: string): string {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const targets = doc.querySelectorAll(`path[data-part="${cssEscape(partId)}"]`);
  targets.forEach((p) => {
    const rect = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', '1');
    rect.setAttribute('y', '1');
    rect.setAttribute('width', '22');
    rect.setAttribute('height', '22');
    rect.setAttribute('fill', 'none');
    rect.setAttribute('stroke', '#dc2626');
    rect.setAttribute('stroke-dasharray', '3 2');
    rect.setAttribute('data-missing-part', partId);
    p.replaceWith(rect);
  });
  return new XMLSerializer().serializeToString(doc.documentElement);
}
