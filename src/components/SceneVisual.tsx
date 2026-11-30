import type { IllustrationId } from '../domain/types';

interface SceneVisualProps {
  illustration: IllustrationId;
  accent: string;
  className?: string;
}

/**
 * 全部用 SVG 画，不依赖任何图片资源，离线打开也能显示。
 */
export function SceneVisual({ illustration, accent, className }: SceneVisualProps) {
  return (
    <svg
      className={className ?? 'scene-visual'}
      viewBox="0 0 240 200"
      role="img"
      aria-label={describe(illustration)}
      data-illustration={illustration}
    >
      <defs>
        <linearGradient id={`sky-${illustration}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={accent} stopOpacity="0.16" />
          <stop offset="100%" stopColor={accent} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="240" height="200" rx="20" fill={`url(#sky-${illustration})`} />
      <line x1="24" y1="166" x2="216" y2="166" stroke={accent} strokeOpacity="0.25" strokeWidth="2" />
      {illustration === 'ice' && <Ice accent={accent} />}
      {illustration === 'water' && <Water accent={accent} />}
      {illustration === 'steam' && <Steam accent={accent} />}
      {illustration === 'condense' && <Condense accent={accent} />}
      {illustration === 'mix-orange' && <Mix accent={accent} left="#e63946" right="#ffd166" result="#f77f00" />}
      {illustration === 'mix-green' && <Mix accent={accent} left="#277da1" right="#ffd166" result="#2a9d8f" />}
      {illustration === 'mix-purple' && <Mix accent={accent} left="#e63946" right="#277da1" result="#7b2cbf" />}
    </svg>
  );
}

function describe(id: IllustrationId): string {
  switch (id) {
    case 'ice':
      return '一块蓝色的冰';
    case 'water':
      return '冰块融化成水';
    case 'steam':
      return '水受热冒出水蒸气';
    case 'condense':
      return '水蒸气在冷表面凝结成水滴';
    case 'mix-orange':
      return '红色和黄色混合成橙色';
    case 'mix-green':
      return '蓝色和黄色混合成绿色';
    case 'mix-purple':
      return '红色和蓝色混合成紫色';
  }
}

function Ice({ accent }: { accent: string }) {
  return (
    <g>
      <path
        d="M82 142 L82 96 L116 72 L156 92 L156 140 L118 160 Z"
        fill={accent}
        fillOpacity="0.55"
        stroke={accent}
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <path d="M82 96 L118 118 L156 92" fill="none" stroke="#ffffff" strokeOpacity="0.7" strokeWidth="2" />
      <path d="M118 118 L118 160" fill="none" stroke="#ffffff" strokeOpacity="0.5" strokeWidth="2" />
      <circle cx="64" cy="58" r="4" fill={accent} fillOpacity="0.5" />
      <circle cx="182" cy="48" r="6" fill={accent} fillOpacity="0.35" />
    </g>
  );
}

function Water({ accent }: { accent: string }) {
  return (
    <g>
      <path
        d="M78 128 L78 106 Q88 96 100 106 Q110 96 120 106 Q130 96 140 106 Q148 96 156 104 L156 128 Q118 144 78 128 Z"
        fill={accent}
        fillOpacity="0.5"
      />
      <path d="M96 104 L108 86 L120 96 L132 80 L142 100" fill="none" stroke={accent} strokeWidth="2.5" strokeLinecap="round" />
      <ellipse cx="118" cy="152" rx="60" ry="12" fill={accent} fillOpacity="0.25" />
      <ellipse cx="118" cy="150" rx="46" ry="8" fill={accent} fillOpacity="0.35" />
    </g>
  );
}

function Steam({ accent }: { accent: string }) {
  return (
    <g>
      <ellipse cx="120" cy="146" rx="52" ry="10" fill={accent} fillOpacity="0.35" />
      <path d="M84 142 Q120 128 156 142" fill="none" stroke={accent} strokeWidth="3" strokeLinecap="round" />
      {[96, 120, 144].map((x, index) => (
        <path
          key={x}
          d={`M${x} 124 C ${x - 12} 108, ${x + 14} 98, ${x - 2} 78 C ${x - 14} 62, ${x + 8} 52, ${x} 38`}
          fill="none"
          stroke={accent}
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeOpacity={0.85 - index * 0.15}
        />
      ))}
      <path
        d="M92 150 L98 166 L142 166 L148 150 Z"
        fill={accent}
        fillOpacity="0.14"
        stroke={accent}
        strokeOpacity="0.5"
        strokeWidth="2"
      />
      <path d="M158 62 C 176 56, 186 68, 184 82 C 182 96, 166 98, 160 88 C 156 80, 160 70, 168 70" fill="none" stroke={accent} strokeWidth="2" strokeDasharray="4 5" />
    </g>
  );
}

function Condense({ accent }: { accent: string }) {
  return (
    <g>
      <rect x="74" y="56" width="92" height="94" rx="10" fill={accent} fillOpacity="0.12" stroke={accent} strokeOpacity="0.55" strokeWidth="2.5" />
      {[94, 118, 142].map((x) => (
        <circle key={x} cx={x} cy="138" r="7" fill={accent} fillOpacity="0.6" />
      ))}
      {[86, 110, 134, 158].map((x) => (
        <circle key={x} cx={x} cy="72" r="4.5" fill={accent} fillOpacity="0.5" />
      ))}
      <circle cx="102" cy="96" r="5.5" fill={accent} fillOpacity="0.45" />
      <circle cx="138" cy="104" r="4" fill={accent} fillOpacity="0.45" />
      <path d="M60 64 C 70 50, 84 46, 92 40" fill="none" stroke={accent} strokeWidth="2" strokeDasharray="4 5" strokeOpacity="0.7" />
      <path d="M180 52 C 172 66, 176 78, 184 84" fill="none" stroke={accent} strokeWidth="2" strokeDasharray="4 5" strokeOpacity="0.7" />
    </g>
  );
}

function Mix({
  accent,
  left,
  right,
  result,
}: {
  accent: string;
  left: string;
  right: string;
  result: string;
}) {
  return (
    <g>
      <circle cx="90" cy="94" r="34" fill={left} fillOpacity="0.85" />
      <circle cx="150" cy="94" r="34" fill={right} fillOpacity="0.85" />
      <path d="M120 66 A34 34 0 0 1 120 122 A34 34 0 0 1 120 66 Z" fill={result} fillOpacity="0.95" />
      <path
        d="M120 132 L128 146 L120 160 L112 146 Z"
        fill={result}
        fillOpacity="0.9"
      />
      <text x="120" y="186" textAnchor="middle" fontSize="13" fill={accent} fillOpacity="0.85">
        混合后
      </text>
    </g>
  );
}
