import { useRef } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { MAXH, MicSpec, divH, mod } from './model';

// 布局常量（px）
const PXH = 0.6;          // 每 0.01mm 的像素
const X0 = 680;           // 固定尺零刻线（套筒左端）的 x 坐标
const BASE = 130;         // 读数基线 y 坐标
const SLEEVE_TOP = 95;
const SLEEVE_BOT = 165;
const THIMBLE_LEN = 150;

interface Props {
  spec: MicSpec;
  posH: number;          // 主轴位置（0.01mm），决定固定尺露出长度
  rotation: number;      // 转筒总转角（格），含零偏
  showSample?: boolean;  // 是否在砧座与测杆间画样品
  interactive?: boolean; // 是否可拖动/键盘拨动
  onChangeK?: (k: number) => void; // interactive 时回调新的总格数
}

export default function MicrometerView({ spec, posH, rotation, showSample, interactive, onChangeK }: Props) {
  const N = spec.divisions;
  const dH = divH(spec);
  const edgeX = X0 + posH * PXH;       // 转筒左缘（逻辑位置）
  const thimbleX = edgeX + 1.5;        // 绘制时略右移，使"刚好压在刻线上"的刻线可见
  const anvilFaceX = X0 - MAXH * PXH;  // 砧座测量面
  const spindleFaceX = anvilFaceX + posH * PXH;
  const aligned = mod(Math.round(rotation), N);
  const maxK = Math.round(MAXH / dH);
  const drag = useRef<{ y: number; k: number } | null>(null);

  // 固定尺刻线：整毫米在基线上方并标数字，半毫米在基线下方
  const marks = [];
  for (let h = 0; h <= MAXH; h += 50) {
    const x = X0 + h * PXH;
    if (h % 100 === 0) {
      marks.push(<line key={h} x1={x} y1={BASE} x2={x} y2={BASE - 16} stroke="#333" strokeWidth={1.4} />);
      marks.push(
        <text key={'t' + h} x={x} y={BASE - 23} fontSize={12} textAnchor="middle" fill="#333">
          {h / 100}
        </text>
      );
    } else {
      marks.push(<line key={h} x1={x} y1={BASE} x2={x} y2={BASE + 13} stroke="#333" strokeWidth={1.2} />);
    }
  }

  // 转筒刻线：把圆周展开成竖排，基线高度处即当前对齐格
  const ticks = [];
  for (let i = -6; i <= 6; i++) {
    const div = mod(aligned + i, N);
    const y = BASE - i * 10;
    if (y < 74 || y > 186) continue;
    const major = div % 5 === 0;
    const len = major ? 20 : 11;
    const hot = i === 0;
    ticks.push(
      <line key={i} x1={thimbleX + 18} y1={y} x2={thimbleX + 18 + len} y2={y}
        stroke={hot ? '#c62828' : '#444'} strokeWidth={hot ? 2.2 : 1.1} />
    );
    if (major) {
      ticks.push(
        <text key={'tl' + i} x={thimbleX + 18 + len + 5} y={y + 3.5} fontSize={11}
          fill={hot ? '#c62828' : '#444'}>
          {div}
        </text>
      );
    }
  }

  const onPointerDown = (e: PointerEvent) => {
    if (!interactive || !onChangeK) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, k: Math.round(posH / dH) };
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!drag.current || !onChangeK) return;
    const dk = Math.round((drag.current.y - e.clientY) / 9);
    onChangeK(Math.min(maxK, Math.max(0, drag.current.k + dk)));
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!interactive || !onChangeK) return;
    const k = Math.round(posH / dH);
    const step = e.shiftKey ? N : 1; // Shift = 一整圈
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      onChangeK(Math.min(maxK, k + step));
      e.preventDefault();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      onChangeK(Math.max(0, k - step));
      e.preventDefault();
    }
  };

  return (
    <div
      className={'mic-view' + (interactive ? ' interactive' : '')}
      tabIndex={interactive ? 0 : -1}
      onKeyDown={onKeyDown}
    >
      <svg viewBox="0 0 1460 240" width="100%" role="img" aria-label="千分尺示意图">
        {/* 尺架 */}
        <path
          d={`M ${anvilFaceX - 8} 152 C 20 190 30 226 120 226 L 500 226 C 610 226 668 202 676 ${SLEEVE_BOT}`}
          stroke="#90a4ae" strokeWidth={16} fill="none" strokeLinecap="round"
        />
        {/* 砧座 */}
        <rect x={anvilFaceX - 16} y={108} width={16} height={44} fill="#b0bec5" stroke="#607d8b" />
        {/* 样品 */}
        {showSample && posH > 0 && (
          <rect x={anvilFaceX} y={110} width={spindleFaceX - anvilFaceX} height={40} rx={5}
            fill="#ffb74d" stroke="#e65100" strokeWidth={1.5} />
        )}
        {/* 测杆 */}
        <rect x={spindleFaceX} y={120} width={X0 - spindleFaceX} height={20} fill="#b0bec5" stroke="#78909c" />
        {/* 套筒（固定尺） */}
        <rect x={X0} y={SLEEVE_TOP} width={MAXH * PXH} height={SLEEVE_BOT - SLEEVE_TOP}
          fill="#eceff1" stroke="#607d8b" />
        <rect x={X0 + MAXH * PXH} y={118} width={180} height={24} fill="#cfd8dc" stroke="#90a4ae" />
        {marks}
        {/* 读数基线 */}
        <line x1={X0 - 6} y1={BASE} x2={X0 + MAXH * PXH} y2={BASE} stroke="#37474f" strokeWidth={1.6} />
        {/* 转筒（盖住未露出的刻线） */}
        <polygon
          points={`${thimbleX},${SLEEVE_TOP - 25} ${thimbleX + 18},${SLEEVE_TOP - 9} ${thimbleX + 18},${SLEEVE_BOT + 9} ${thimbleX},${SLEEVE_BOT + 25}`}
          fill="#e0e0e0" stroke="#616161"
        />
        <rect x={thimbleX + 18} y={SLEEVE_TOP - 25} width={THIMBLE_LEN - 18} height={SLEEVE_BOT - SLEEVE_TOP + 50}
          fill="#e0e0e0" stroke="#616161" />
        {/* 基线在转筒上的延长虚线 */}
        <line x1={thimbleX + 18} y1={BASE} x2={thimbleX + THIMBLE_LEN} y2={BASE}
          stroke="#c62828" strokeWidth={1.2} strokeDasharray="4 3" />
        {ticks}
        {/* 可交互热区 */}
        {interactive && (
          <rect
            x={thimbleX} y={SLEEVE_TOP - 25} width={THIMBLE_LEN} height={SLEEVE_BOT - SLEEVE_TOP + 50}
            fill="transparent" style={{ cursor: 'ns-resize' }}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove}
            onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          />
        )}
        {/* 标注 */}
        <text x={anvilFaceX - 8} y={100} fontSize={11} textAnchor="middle" fill="#555">砧座</text>
        {showSample && posH > 0 && (
          <text x={(anvilFaceX + spindleFaceX) / 2} y={102} fontSize={11} textAnchor="middle" fill="#e65100">样品</text>
        )}
        <text x={X0 + 300} y={88} fontSize={11} fill="#555">固定尺</text>
        <text x={thimbleX + 84} y={212} fontSize={11} textAnchor="middle" fill="#555">转筒</text>
      </svg>
    </div>
  );
}
