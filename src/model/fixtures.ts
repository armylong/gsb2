import { parseDelimitedText } from './clipboard';
import type { Block, Cell, ClipboardPayload, Grid } from './types';

type CellSpec = [r: number, c: number, rows: number, cols: number, text: string, value?: number | null];

function buildGrid(idPrefix: string, rows: number, cols: number, specs: CellSpec[], name: string): Grid {
  const cells: Cell[] = specs.map(([r, c, rs, cs, text, value], index) => ({
    id: `${idPrefix}${index + 1}`,
    r,
    c,
    rows: rs,
    cols: cs,
    text,
    value: value === undefined ? null : value,
  }));
  // 夹具必须是完整铺满的表格，否则后面的算法假设不成立。
  const covered = rows * cols;
  const area = cells.reduce((sum, cell) => sum + cell.rows * cell.cols, 0);
  if (area !== covered) {
    throw new Error(`fixture ${name} tiling mismatch: ${area} / ${covered}`);
  }
  return { rows, cols, cells };
}

/** 来源表：含横向、纵向和 2×2 合并，以及文字为空但值为 0 的格子。 */
export function sourceFixture(): Grid {
  return buildGrid(
    's',
    5,
    5,
    [
      [0, 0, 1, 1, '组别'],
      [0, 1, 1, 2, '课题'],
      [0, 3, 1, 1, '主讲'],
      [0, 4, 1, 1, '课时'],
      [1, 0, 1, 1, '语文组'],
      [1, 1, 1, 2, '古诗文阅读'],
      [1, 3, 1, 1, '张老师'],
      [1, 4, 1, 1, '', 2],
      [2, 0, 1, 1, '数学组'],
      [2, 1, 1, 2, '函数专题'],
      [2, 3, 1, 1, '李老师'],
      [2, 4, 1, 1, '', 0],
      [3, 0, 2, 1, '英语组'],
      [3, 1, 2, 2, '写作工作坊'],
      [3, 3, 2, 1, '王老师'],
      [3, 4, 1, 1, '', 3],
      [4, 4, 1, 1, '', 1],
    ],
    'source',
  );
}

/** 目的地表：标题整行合并、一个 2×2 的“合计”块（文字 + 数值 0），尾部留了空行便于演示扩表。 */
export function destFixture(): Grid {
  return buildGrid(
    'd',
    8,
    6,
    [
      [0, 0, 1, 6, '教研讲义 · 副本'],
      [1, 0, 1, 1, '组别'],
      [1, 1, 1, 2, '课题'],
      [1, 3, 1, 1, '主讲'],
      [1, 4, 1, 1, '课时'],
      [1, 5, 1, 1, '备注'],
      [2, 0, 1, 1, '语文组'],
      [2, 1, 2, 2, '合计', 0],
      [2, 3, 1, 1, '张老师'],
      [2, 4, 1, 1, '', 2],
      [2, 5, 1, 1, ''],
      [3, 0, 1, 1, '数学组'],
      [3, 3, 1, 1, '李老师'],
      [3, 4, 1, 1, '', 0],
      [3, 5, 1, 1, ''],
      [4, 0, 2, 1, '英语组'],
      [4, 1, 2, 2, '写作工作坊'],
      [4, 3, 2, 1, '王老师'],
      [4, 4, 1, 1, '', 3],
      [4, 5, 1, 1, ''],
      [5, 4, 1, 1, '', 1],
      [5, 5, 1, 1, ''],
      [6, 0, 1, 1, ''],
      [6, 1, 1, 1, ''],
      [6, 2, 1, 1, ''],
      [6, 3, 1, 1, ''],
      [6, 4, 1, 1, ''],
      [6, 5, 1, 1, ''],
      [7, 0, 1, 1, ''],
      [7, 1, 1, 1, ''],
      [7, 2, 1, 1, ''],
      [7, 3, 1, 1, ''],
      [7, 4, 1, 1, ''],
      [7, 5, 1, 1, ''],
    ],
    'dest',
  );
}

/** 来源表 1~2 行、0~2 列切出的 2×3 块，自身合并结构保持完整。 */
export function demoBlock(): Block {
  return {
    rows: 2,
    cols: 3,
    cells: [
      { r: 0, c: 0, rows: 1, cols: 1, text: '语文组', value: null },
      { r: 0, c: 1, rows: 1, cols: 2, text: '古诗文阅读', value: null },
      { r: 1, c: 0, rows: 1, cols: 1, text: '数学组', value: null },
      { r: 1, c: 1, rows: 1, cols: 2, text: '函数专题', value: null },
    ],
  };
}

/** 起点 (2,2) 时，2×3 的块只盖住 2×2 合并块的右半，属于“半块覆盖”。 */
export const DEMO_HALF_COVER_START = { r: 2, c: 2 } as const;

export const DEMO_TEXT_SAMPLE = '语文组\t古诗文阅读\t张老师\t2\n数学组\t函数专题\t李老师\t0';

export function demoBlockPayload(): ClipboardPayload {
  return {
    kind: 'block',
    block: demoBlock(),
    originRect: { r: 1, c: 0, rows: 2, cols: 3 },
    originTable: 'source',
    rawText: '语文组\t古诗文阅读\t\t\n数学组\t函数专题\t',
    label: '内置示例：来源表 1~2 行 × 0~2 列（2×3，含一行合并）',
  };
}

export function demoTextPayload(): ClipboardPayload {
  const block = parseDelimitedText(DEMO_TEXT_SAMPLE);
  return {
    kind: 'text',
    block,
    rawText: DEMO_TEXT_SAMPLE,
    label: '内置示例：系统剪贴板里的 2 行 × 4 列纯文本',
  };
}

/** 测试里用的坐标：目标表 2×2 合并块右上角被盖住的位置。 */
export const DEMO_TARGET_MERGE = { r: 2, c: 1, rows: 2, cols: 2 } as const;
