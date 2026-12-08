import type { SealId } from './types';

interface SealSpec {
  id: SealId;
  name: string;
  shape: 'circle' | 'ellipse';
  ringColor: string;
  ringWidth: number;
  ringText: string;
  centerText: string;
}

/**
 * 与 public/resources/seal-assets.json 描述的两枚内置印章保持一致的本地绘制参数。
 * 真实产品里这些参数来自下载完的素材包；演示里用 SVG 直接绘制，
 * 素材包的「下载完成」仍是插件就绪的必要条件（见 buggy / fixed 入口）。
 */
export const SEAL_SPECS: Record<SealId, SealSpec> = {
  contract: {
    id: 'contract',
    name: '合同专用章',
    shape: 'circle',
    ringColor: '#c0392b',
    ringWidth: 5,
    ringText: '示例科技有限公司合同专用章',
    centerText: '合同专用章',
  },
  finance: {
    id: 'finance',
    name: '财务专用章',
    shape: 'ellipse',
    ringColor: '#9b2d20',
    ringWidth: 4,
    ringText: '示例科技有限公司财务专用章',
    centerText: '财务专用章',
  },
};

/** 五角星 path，中心 (60,58)，外接圆半径约 20 */
function starPath(cx: number, cy: number, outerR: number, innerR: number): string {
  const points: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    points.push(`${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`);
  }
  return `M ${points.join(' L ')} Z`;
}

/** 沿环形排布文字（简单等角分布，演示用途） */
function ringTextPath(text: string, radius: number, startAngle: number, step: number): string {
  const chars = [...text];
  return chars
    .map((ch, i) => {
      const angle = startAngle + i * step;
      const x = 60 + radius * Math.cos(angle);
      const y = 60 + radius * Math.sin(angle);
      const rotate = (angle * 180) / Math.PI + 90;
      return `<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" transform="rotate(${rotate.toFixed(1)} ${x.toFixed(2)} ${y.toFixed(2)})">${ch}</text>`;
    })
    .join('');
}

/** 生成一枚 120x120 的印章 SVG 字符串 */
export function renderSealSvg(sealId: SealId): string {
  const spec = SEAL_SPECS[sealId];
  const isEllipse = spec.shape === 'ellipse';
  const ring = isEllipse
    ? `<ellipse cx="60" cy="60" rx="54" ry="44" fill="none" stroke="${spec.ringColor}" stroke-width="${spec.ringWidth}"/>`
    : `<circle cx="60" cy="60" r="52" fill="none" stroke="${spec.ringColor}" stroke-width="${spec.ringWidth}"/>`;

  const textRadius = isEllipse ? 46 : 40;
  const chars = [...spec.ringText];
  const step = (Math.PI * 1.35) / Math.max(chars.length - 1, 1);
  const startAngle = -Math.PI / 2 - ((chars.length - 1) * step) / 2;

  return `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">
  ${ring}
  <g fill="${spec.ringColor}" font-size="9.5" font-weight="700" text-anchor="middle" font-family="'PingFang SC','Microsoft YaHei',sans-serif">
    ${ringTextPath(spec.ringText, textRadius, startAngle, step)}
  </g>
  <path d="${starPath(60, 54, 13, 5.2)}" fill="${spec.ringColor}"/>
  <text x="60" y="90" text-anchor="middle" font-size="11" font-weight="700"
        fill="${spec.ringColor}" font-family="'PingFang SC','Microsoft YaHei',sans-serif">${spec.centerText}</text>
</svg>`.trim();
}
