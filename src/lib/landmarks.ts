/** 示例界标：角度为样例数字，仅用于演示吸附 */
export interface Landmark {
  angle: number;
  label: string;
  kind: 'cardinal' | 'scene';
}

export const LANDMARKS: Landmark[] = [
  { angle: 0, label: '0° 北', kind: 'cardinal' },
  { angle: 45, label: '45° 东北', kind: 'cardinal' },
  { angle: 90, label: '90° 东', kind: 'cardinal' },
  { angle: 135, label: '135° 东南', kind: 'cardinal' },
  { angle: 180, label: '180° 南', kind: 'cardinal' },
  { angle: 225, label: '225° 西南', kind: 'cardinal' },
  { angle: 270, label: '270° 西', kind: 'cardinal' },
  { angle: 315, label: '315° 西北', kind: 'cardinal' },
  { angle: 60, label: '60° 山脊', kind: 'scene' },
  { angle: 210, label: '210° 楼群', kind: 'scene' },
  { angle: 300, label: '300° 天线', kind: 'scene' },
];
