import type { ComponentType, KeyEvent, MatrixConfig } from './types.ts';
import { keyId } from './types.ts';

/** 内置教学摆法：一套正常多键 + 两组容易误判的情况 */
export interface Preset {
  id: string;
  name: string;
  description: string;
  config: MatrixConfig;
  events: KeyEvent[];
}

const LABELS_4x4 = ['1', '2', '3', 'A', '4', '5', '6', 'B', '7', '8', '9', 'C', '*', '0', '#', 'D'];

function events(entries: [number, number, 'down' | 'up'][]): KeyEvent[] {
  return entries.map(([r, c, type], seq) => ({ seq, keyId: keyId(r, c), type }));
}

function baseConfig(global: ComponentType, overrides: Record<string, ComponentType> = {}): MatrixConfig {
  return {
    dims: { rows: 4, cols: 4 },
    labels: [...LABELS_4x4],
    components: { global, overrides },
  };
}

export const PRESETS: Preset[] = [
  {
    id: 'normal-multikey',
    name: '正常多键（无冲突）',
    description:
      '三个不在同一矩形角上的键：1(r0c0)、6(r1c2)、9(r2c0)。即使不装二极管也凑不出闭合回路，全程只有真实按下的键被读到。',
    config: baseConfig('none'),
    events: events([
      [0, 0, 'down'],
      [1, 2, 'down'],
      [2, 0, 'down'],
      [2, 0, 'up'],
      [1, 2, 'up'],
      [0, 0, 'up'],
    ]),
  },
  {
    id: 'ghost-rectangle',
    name: '误判一：三角 ghost（多读）',
    description:
      '不装任何元件，按住矩形三个角 1(r0c0)、2(r0c1)、5(r1c1)。扫描 R1 行时电流经三颗开关绕到 C0，第四个角 4(r1c0) 被凭空读成按下——这就是"三个键一起按多报一个"。',
    config: baseConfig('none'),
    events: events([
      [0, 0, 'down'],
      [0, 1, 'down'],
      [1, 1, 'down'],
      [1, 1, 'up'],
      [0, 1, 'up'],
      [0, 0, 'up'],
    ]),
  },
  {
    id: 'reversed-diode',
    name: '误判二：二极管装反（漏读）',
    description:
      '全部装 行→列 二极管本可消除 ghost；把键 5(r1c1) 的二极管换成 列→行（装反）后，扫描 R1 时它反向截止直接漏读；而 r0c1 这颗仍为双向旁路，ghost 路径依旧存在。',
    config: baseConfig('diode-r2c', { [keyId(1, 1)]: 'diode-c2r' }),
    events: events([
      [0, 0, 'down'],
      [0, 1, 'down'],
      [1, 1, 'down'],
      [1, 1, 'up'],
      [0, 1, 'up'],
      [0, 0, 'up'],
    ]),
  },
];
