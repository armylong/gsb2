import type { PuppetPose, Track } from '../model/types';

interface PaperFigureProps {
  track: Track;
  /** 纸偶姿态；背景轨忽略 */
  pose?: PuppetPose;
  /** 明确留空 / 未排时半透明虚线占位 */
  present: boolean;
}

const PAPER = '#f3e2c0';
const PAPER_SHADOW = '#d8bd8c';
const INK = '#5b4636';

/** 假纸偶：纸片厚度 + 关节姿态，全部用 SVG 画，不依赖外部图片 */
export function PaperFigure({ track, pose, present }: PaperFigureProps) {
  if (track.kind === 'background') {
    return <Backdrop />;
  }
  if (!present) {
    return (
      <g opacity={0.28}>
        <Puppet pose={pose ?? 'idle'} />
      </g>
    );
  }
  return <Puppet pose={pose ?? 'idle'} />;
}

function Backdrop() {
  return (
    <g>
      <rect x={0} y={0} width={480} height={270} fill="#e9ddc6" />
      {/* 墙面和地板 */}
      <rect x={0} y={0} width={480} height={180} fill="#efe6d2" />
      <rect x={0} y={180} width={480} height={90} fill="#d9c39a" />
      <line x1={0} y1={180} x2={480} y2={180} stroke="#b9a174" strokeWidth={2} />
      {/* 屏风 */}
      <rect x={318} y={66} width={120} height={114} rx={4} fill="#c9a86f" stroke="#a3824c" strokeWidth={3} />
      <line x1={358} y1={66} x2={358} y2={180} stroke="#a3824c" strokeWidth={2} />
      <line x1={398} y1={66} x2={398} y2={180} stroke="#a3824c" strokeWidth={2} />
      {/* 窗户 */}
      <rect x={42} y={34} width={96} height={84} rx={3} fill="#bcd3d8" stroke="#8aa6ad" strokeWidth={3} />
      <line x1={90} y1={34} x2={90} y2={118} stroke="#8aa6ad" strokeWidth={2} />
      <line x1={42} y1={76} x2={138} y2={76} stroke="#8aa6ad" strokeWidth={2} />
    </g>
  );
}

function Puppet({ pose }: { pose: PuppetPose }) {
  // 不同姿态只动四肢角度，纸片身体不变
  const leftArm = ARM_ROT[pose].left;
  const rightArm = ARM_ROT[pose].right;
  const leftLeg = LEG_ROT[pose].left;
  const rightLeg = LEG_ROT[pose].right;
  const bodyShiftY = pose === 'duck' ? 18 : 0;

  return (
    <g>
      {/* 纸片投影 */}
      <ellipse cx={100} cy={232} rx={52} ry={10} fill="rgba(80,60,35,0.22)" />
      <g transform={`translate(0 ${bodyShiftY})`}>
        {/* 腿 */}
        <g transform={`rotate(${leftLeg} 84 168)`}>
          <rect x={76} y={164} width={16} height={52} rx={7} fill={PAPER_SHADOW} stroke={INK} strokeWidth={2.5} />
        </g>
        <g transform={`rotate(${rightLeg} 116 168)`}>
          <rect x={108} y={164} width={16} height={52} rx={7} fill={PAPER} stroke={INK} strokeWidth={2.5} />
        </g>
        {/* 躯干纸片 */}
        <path
          d="M66 104 q34 -22 68 0 l8 66 q-42 18 -84 0 z"
          fill={PAPER}
          stroke={INK}
          strokeWidth={2.5}
        />
        {/* 手臂 */}
        <g transform={`rotate(${leftArm} 72 112)`}>
          <rect x={60} y={108} width={14} height={46} rx={6} fill={PAPER_SHADOW} stroke={INK} strokeWidth={2.5} />
        </g>
        <g transform={`rotate(${rightArm} 128 112)`}>
          <rect x={126} y={108} width={14} height={46} rx={6} fill={PAPER} stroke={INK} strokeWidth={2.5} />
        </g>
        {/* 脖子 + 头 */}
        <rect x={92} y={78} width={16} height={18} fill={PAPER_SHADOW} stroke={INK} strokeWidth={2.5} />
        <circle cx={100} cy={60} r={26} fill={PAPER} stroke={INK} strokeWidth={2.5} />
        {/* 五官 */}
        <circle cx={91} cy={58} r={3} fill={INK} />
        <circle cx={109} cy={58} r={3} fill={INK} />
        <path d="M90 70 q10 8 20 0" fill="none" stroke={INK} strokeWidth={2.5} strokeLinecap="round" />
        {/* 关节铆钉 */}
        <circle cx={100} cy={128} r={3.2} fill={INK} />
        <circle cx={84} cy={168} r={3} fill={INK} />
        <circle cx={116} cy={168} r={3} fill={INK} />
      </g>
    </g>
  );
}

const ARM_ROT: Record<PuppetPose, { left: number; right: number }> = {
  idle: { left: 8, right: -8 },
  stepL: { left: 22, right: -24 },
  stepR: { left: -24, right: 22 },
  reach: { left: 10, right: -78 },
  duck: { left: 30, right: -30 },
};

const LEG_ROT: Record<PuppetPose, { left: number; right: number }> = {
  idle: { left: 0, right: 0 },
  stepL: { left: -20, right: 18 },
  stepR: { left: 18, right: -20 },
  reach: { left: 0, right: 0 },
  duck: { left: 34, right: -34 },
};
