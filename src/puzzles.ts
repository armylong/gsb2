import type { PuzzleDef } from './engine';

// 坐标约定:孔用网格坐标 (x,y),h 托盘沿 x 增长,v 托盘沿 y 增长。
// 交叠托盘通过引用同一个孔 id 来共享公共位置;带子在交叉处可以没有孔(只视觉交叠)。

export const PUZZLE_1: PuzzleDef = {
  id: 'p1',
  name: '题一:借空位错开长杯',
  description:
    '红色长杯横在中央,T1 被橙色杯 E 挡在 p13 抽不动。先抽出 T2 把 E 借到空位 p23,长杯才能整体右移;注意不是每个合法动作都有用——长杯直接转向是死路。',
  holes: [
    // T1(横, y=2)
    { id: 'p10', x: 1, y: 2 },
    { id: 'p11', x: 2, y: 2 },
    { id: 'p12', x: 3, y: 2 },
    { id: 'p13', x: 4, y: 2 },
    // T3(竖, x=2),在 y=2 处与 T1 视觉交叉但不开孔
    { id: 'p30', x: 2, y: 0 },
    { id: 'p31', x: 2, y: 1 },
    { id: 'p32', x: 2, y: 3 },
    // T2(竖, x=4),槽 2 与 p13 共用
    { id: 'p20', x: 4, y: 0 },
    { id: 'p21', x: 4, y: 1 },
    { id: 'p23', x: 4, y: 3 },
    // T4(竖, x=1),槽 2 与 p10 共用
    { id: 'p40', x: 1, y: 0 },
    { id: 'p41', x: 1, y: 1 },
  ],
  trays: [
    { id: 'T1', dir: 'h', slots: ['p10', 'p11', 'p12', 'p13'], maxOffset: 1, label: 'T1 横托' },
    { id: 'T3', dir: 'v', slots: ['p30', 'p31', 'p32'], maxOffset: 1, label: 'T3 竖托' },
    { id: 'T2', dir: 'v', slots: ['p20', 'p21', 'p13', 'p23'], maxOffset: 1, label: 'T2 竖托' },
    { id: 'T4', dir: 'v', slots: ['p40', 'p41', 'p10'], maxOffset: 1, label: 'T4 竖托' },
  ],
  cups: [
    {
      id: 'A', color: '#e5484d', length: 2, homeTray: 'T1', anchor: 1, orient: 'along',
      // 目标:T1 右移一格后,长杯占 p12+p13(必须先让 E 腾出 p13)
      goalHoles: ['p12', 'p13'],
    },
    { id: 'D', color: '#3e88f7', length: 1, homeTray: 'T3', anchor: 0, orient: 'along', goalHoles: ['p31'] },
    { id: 'F', color: '#30a46c', length: 1, homeTray: 'T2', anchor: 0, orient: 'along', goalHoles: ['p21'] },
    { id: 'E', color: '#f5a524', length: 1, homeTray: 'T2', anchor: 2, orient: 'along', goalHoles: ['p23'] },
    { id: 'B', color: '#8e6ce0', length: 1, homeTray: 'T4', anchor: 1, orient: 'along', goalHoles: ['p10'] },
  ],
};

export const PUZZLE_2: PuzzleDef = {
  id: 'p2',
  name: '题二:中途死局(无合法抽动)',
  description:
    '这是一个走到一半的局面:每条托盘的抽动都会在半路撞杯或把杯子带出板外,长杯也转不动。用「检查合法动作」确认死局,只能撤销或重来。',
  holes: [
    { id: 'q10', x: 1, y: 2 },
    { id: 'q11', x: 2, y: 2 },
    { id: 'q12', x: 3, y: 2 },
    { id: 'q13', x: 4, y: 2 },
    { id: 'q20', x: 2, y: 0 },
    { id: 'q21', x: 2, y: 1 },
    { id: 'q23', x: 2, y: 3 },
    { id: 'q30', x: 3, y: 0 },
    { id: 'q31', x: 3, y: 1 },
    { id: 'q33', x: 3, y: 3 },
    { id: 'q40', x: 1, y: 0 },
    { id: 'q41', x: 1, y: 1 },
  ],
  trays: [
    { id: 'Q1', dir: 'h', slots: ['q10', 'q11', 'q12', 'q13'], maxOffset: 1, label: 'Q1 横托' },
    { id: 'Q2', dir: 'v', slots: ['q20', 'q21', 'q11', 'q23'], maxOffset: 1, label: 'Q2 竖托' },
    { id: 'Q3', dir: 'v', slots: ['q30', 'q31', 'q12', 'q33'], maxOffset: 1, label: 'Q3 竖托' },
    { id: 'Q4', dir: 'v', slots: ['q40', 'q41', 'q10'], maxOffset: 1, label: 'Q4 竖托' },
  ],
  cups: [
    // 长杯目标设在远处,当前局面不可达
    { id: 'G', color: '#e5484d', length: 2, homeTray: 'Q1', anchor: 0, orient: 'along', goalHoles: ['q12', 'q13'] },
    { id: 'H', color: '#3e88f7', length: 1, homeTray: 'Q2', anchor: 0, orient: 'along', goalHoles: ['q20'] },
    { id: 'I', color: '#17a2b8', length: 1, homeTray: 'Q2', anchor: 3, orient: 'along', goalHoles: ['q23'] },
    { id: 'K', color: '#f5a524', length: 1, homeTray: 'Q3', anchor: 0, orient: 'along', goalHoles: ['q30'] },
    { id: 'L', color: '#e668a3', length: 1, homeTray: 'Q3', anchor: 3, orient: 'along', goalHoles: ['q33'] },
    { id: 'M', color: '#30a46c', length: 1, homeTray: 'Q3', anchor: 2, orient: 'along', goalHoles: ['q12'] },
    { id: 'J', color: '#8e6ce0', length: 1, homeTray: 'Q4', anchor: 1, orient: 'along', goalHoles: ['q41'] },
    // N 占着 Q4 与 Q1 的共享孔 q10:Q4 抽出会把 J 带出板外,且 q10 被占,双向封死
    { id: 'N', color: '#a0a4ab', length: 1, homeTray: 'Q4', anchor: 2, orient: 'along', goalHoles: ['q10'] },
  ],
};

export const PUZZLES: PuzzleDef[] = [PUZZLE_1, PUZZLE_2];
