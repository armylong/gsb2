import type { PointerEventHandler } from 'react';
import type { Prim } from '../types';

interface PrimitiveViewProps {
  p: Prim;
  /** render a selection highlight copy (blue, thicker) */
  highlight?: boolean;
  onPointerDown?: PointerEventHandler<SVGElement>;
}

/** Renders one declarative primitive as React SVG. */
export function PrimitiveView({ p, highlight = false, onPointerDown }: PrimitiveViewProps) {
  const isHit = !!p.hit;
  // Selection highlight is an outline-only blue over-stroke: a tagged part may
  // be a large filled silhouette (the clock case) that covers other parts, so a
  // fill tint would wash out the whole drawing.
  const stroke = highlight ? '#2563eb' : p.stroke;
  const strokeWidth = highlight ? Math.max(2.6, (p.strokeWidth ?? 1) * 2.1) : p.strokeWidth;
  const common = {
    stroke,
    strokeWidth,
    opacity: p.opacity,
    strokeDasharray: p.dash,
    strokeLinecap: p.linecap,
    onPointerDown,
    pointerEvents: isHit ? ('all' as const) : undefined,
  };

  let fill = p.fill;
  if (highlight) fill = p.kind === 'text' ? '#1d4ed8' : 'none';

  switch (p.kind) {
    case 'line':
      return <line x1={p.x1} y1={p.y1} x2={p.x2} y2={p.y2} fill="none" {...common} />;
    case 'circle':
      return <circle cx={p.cx} cy={p.cy} r={p.r} fill={fill ?? 'none'} {...common} />;
    case 'ellipse':
      return <ellipse cx={p.cx} cy={p.cy} rx={p.rx} ry={p.ry} fill={fill ?? 'none'} {...common} />;
    case 'rect':
      return (
        <rect
          x={p.x}
          y={p.y}
          width={p.width}
          height={p.height}
          rx={p.rx}
          ry={p.rx}
          fill={fill ?? 'none'}
          {...common}
        />
      );
    case 'path':
      return <path d={p.d} fill={fill ?? 'none'} {...common} />;
    case 'polygon':
      return <polygon points={p.points} fill={fill ?? 'none'} {...common} />;
    case 'text':
      return (
        <text
          x={p.x}
          y={p.y}
          fontSize={p.fontSize}
          fontWeight={p.fontWeight}
          textAnchor={p.textAnchor}
          fontFamily={p.fontFamily}
          fill={highlight ? '#1d4ed8' : p.fill}
          opacity={p.opacity}
          style={{ letterSpacing: p.letterSpacing ? `${p.letterSpacing}px` : undefined }}
        >
          {p.text}
        </text>
      );
    default:
      return null;
  }
}

/** The clock line art plus the blue highlight overlay for the selected part. */
export function ArtLayer({ prims, selectedPartId }: { prims: Prim[]; selectedPartId: string | null }) {
  return (
    <g>
      {prims.map((p, i) => (
        <PrimitiveView key={`art-${i}`} p={p} />
      ))}
      {selectedPartId &&
        prims
          .filter((p) => p.partId === selectedPartId)
          .map((p, i) => <PrimitiveView key={`hl-${i}`} p={p} highlight />)}
    </g>
  );
}
