import { memo, useId } from 'react';
import type { ProofData, SegmentKey, Variant } from '../types';
import {
  CENTER,
  LAYOUTS,
  VIEWBOX,
  alignToSvg,
  fitSegment,
  ringArcPath,
} from '../layout';

interface MedalSvgProps {
  proof: ProofData;
  variant: Variant;
  /** 高亮某一段（比较/捡回时用） */
  highlight?: SegmentKey | null;
  /** 尺寸（px），两处比较时传同样的值，保证尺幅一致 */
  size?: number;
  /** 打印模式：弱化装饰、保留红色超限标记 */
  forPrint?: boolean;
}

const OVERFLOW_COLOR = '#c0392b';
const NORMAL_INK = '#2b2b2b';
const MUTED_INK = '#9a9a9a';

function MedalSvgInner({ proof, variant, highlight, size = 320, forPrint = false }: MedalSvgProps) {
  const layout = LAYOUTS[variant];
  const fits = {
    title: fitSegment(proof.title.text, 'title', variant),
    signature: fitSegment(proof.signature.text, 'signature', variant),
    ring: fitSegment(proof.ring.text, 'ring', variant),
  };

  const rawId = useId();
  const ringId = `ring-arc-${variant}-${rawId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const ringPath = ringArcPath(layout.ringRadius, layout.ringSweepDeg);
  const outerR = 196;
  const innerRingR = layout.ringRadius - 16;

  const segColor = (key: SegmentKey): string => {
    if (!fits[key].fits) return OVERFLOW_COLOR;
    if (highlight && highlight !== key) return MUTED_INK;
    return NORMAL_INK;
  };

  const titleLines = fits.title.lines;
  const sigLines = fits.signature.lines;

  const anchorFor = (key: SegmentKey): 'start' | 'middle' | 'end' =>
    alignToSvg(proof[key].align);

  const xForAlign = (key: SegmentKey): number => {
    if (proof[key].align === 'left') return CENTER - layout.centerWidth / 2;
    if (proof[key].align === 'right') return CENTER + layout.centerWidth / 2;
    return CENTER;
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${VIEWBOX} ${VIEWBOX}`}
      role="img"
      aria-label={`${layout.label}章面校样`}
      style={{ display: 'block' }}
    >
      <defs>
        <path id={ringId} d={ringPath} fill="none" />
      </defs>

      {/* 章坯 */}
      <circle cx={CENTER} cy={CENTER} r={outerR} fill="#f7f3ea" stroke="#8a7a5c" strokeWidth={forPrint ? 1.5 : 3} />
      <circle cx={CENTER} cy={CENTER} r={innerRingR} fill="none" stroke="#b7a98c" strokeWidth={1.5} />
      {/* 窄边：再补一圈内沿，直观显示边变窄 */}
      {variant === 'narrow' && (
        <circle cx={CENTER} cy={CENTER} r={innerRingR - 12} fill="none" stroke="#d4c9b2" strokeWidth={1} strokeDasharray="4 4" />
      )}

      {/* 外圈弧排文字（只有一行，断行即超限） */}
      {fits.ring.lineCount > 0 && (
        <text
          fill={segColor('ring')}
          fontSize={layout.ringFontSize}
          letterSpacing="1.5"
          fontWeight={600}
        >
          <textPath href={`#${ringId}`} startOffset="50%" textAnchor="middle">
            {proof.ring.text.replace(/\n/g, ' ')}
          </textPath>
        </text>
      )}

      {/* 标题：逐行渲染，超宽行红色 */}
      {titleLines.map((line, i) => {
        const overflow = fits.title.overflowLineIndexes.includes(i);
        return (
          <text
            key={`t-${i}`}
            x={xForAlign('title')}
            y={layout.titleY + i * layout.titleLineHeight}
            textAnchor={anchorFor('title')}
            fontSize={layout.titleFontSize}
            fontWeight={700}
            fill={overflow ? OVERFLOW_COLOR : segColor('title')}
          >
            {line || ' '}
          </text>
        );
      })}

      {/* 署名 */}
      {sigLines.map((line, i) => {
        const overflow = fits.signature.overflowLineIndexes.includes(i);
        return (
          <text
            key={`s-${i}`}
            x={xForAlign('signature')}
            y={layout.signatureY + i * (layout.signatureFontSize + 4)}
            textAnchor={anchorFor('signature')}
            fontSize={layout.signatureFontSize}
            fill={overflow ? OVERFLOW_COLOR : segColor('signature')}
          >
            {line || ' '}
          </text>
        );
      })}

      {/* 放不下的角标，窄边预览里直接指出是哪一处 */}
      {(['title', 'signature', 'ring'] as SegmentKey[]).map((key) => {
        if (fits[key].fits) return null;
        const labels: Record<SegmentKey, string> = { title: '题', signature: '署', ring: '圈' };
        const positions: Record<SegmentKey, { x: number; y: number }> = {
          title: { x: CENTER - 150, y: 78 },
          signature: { x: CENTER + 150, y: 300 },
          ring: { x: CENTER + 150, y: 78 },
        };
        const p = positions[key];
        return (
          <g key={`warn-${key}`}>
            <circle cx={p.x} cy={p.y} r={13} fill={OVERFLOW_COLOR} />
            <text x={p.x} y={p.y + 5} textAnchor="middle" fontSize={14} fontWeight={700} fill="#fff">
              {labels[key]}
            </text>
          </g>
        );
      })}

      {/* 缺失段的占位提示（浅色虚线框，仅屏幕显示，打印不输出占位） */}
      {!forPrint && fits.signature.lineCount === 0 && (
        <text x={CENTER} y={layout.signatureY} textAnchor="middle" fontSize={13} fill={MUTED_INK} strokeDasharray="3 3">
          （无署名）
        </text>
      )}
    </svg>
  );
}

export const MedalSvg = memo(MedalSvgInner);
