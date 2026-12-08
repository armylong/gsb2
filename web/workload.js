// A fixed gesture track shared by the live demo and the on-demand replay.
// Positions are fractions of available travel so readings stay identical on any width.

export const GESTURE_TRACK = [
  { x: 0.00, y: 0.00, mm: 12.0, unit: 'mm', note: '按下纸尺' },
  { x: 0.08, y: 0.04, mm: 24.0, unit: 'mm', note: '向右拖' },
  { x: 0.16, y: 0.08, mm: 37.0, unit: 'mm', note: '继续拖' },
  { x: 0.24, y: 0.10, mm: 51.0, unit: 'mm', note: '到中段' },
  { x: 0.32, y: 0.08, mm: 64.0, unit: 'mm', note: '读数跟随' },
  { x: 0.40, y: 0.04, mm: 76.0, unit: 'mm', note: '接近右端' },
  { x: 0.44, y: 0.00, mm: 84.0, unit: 'mm', note: '停下' },
  { x: 0.44, y: 0.00, mm: 84.0, unit: 'cm', note: '⌘U 切到厘米' },
  { x: 0.40, y: 0.06, mm: 90.0, unit: 'cm', note: '厘米下继续拖' },
  { x: 0.34, y: 0.12, mm: 99.0, unit: 'cm', note: '回拖' },
  { x: 0.28, y: 0.16, mm: 104.5, unit: 'cm', note: '接近末端' },
  { x: 0.22, y: 0.18, mm: 111.0, unit: 'cm', note: '松手' },
  { x: 0.22, y: 0.18, mm: 30.0, unit: 'in', note: '⌘U 切到英寸 + 输入 30' },
  { x: 0.30, y: 0.12, mm: 45.0, unit: 'in', note: '方向键微调' },
  { x: 0.38, y: 0.06, mm: 60.0, unit: 'in', note: '继续微调' },
  { x: 0.46, y: 0.02, mm: 78.0, unit: 'in', note: '方向键继续' },
  { x: 0.50, y: 0.00, mm: 96.0, unit: 'in', note: '收尾' },
];

export const CHECKPOINTS = [0, 3, 7, 12, 16];

export const REPLAY_FPS = 60;
