import { describe, expect, it } from 'vitest';
import { CORNER_SAMPLE, CROSSFRAME_SAMPLE } from './samples';
import { countSample } from './engine';
import { buildCompare } from './diff';
import { locateCenter, locateWholeCircle, sampleToLocal, localToSample } from './geometry';
import { buildAttributionCsv, buildCellCountsCsv } from './exporters';
import { buildGridSvg, RULE_TEXT } from './exportSvg';
import type { Convention, GridConfig } from './types';

const cornerGrid = CORNER_SAMPLE.defaultGrid;
const crossGrid = CROSSFRAME_SAMPLE.defaultGrid;

function assign(result: ReturnType<typeof countSample>, id: string) {
  const a = result.assignments.find((x) => x.point.id === id);
  if (!a) throw new Error(`missing ${id}`);
  return a;
}

function runCorner(overrides: Partial<GridConfig> = {}, convention: Convention = 'center', excluded: string[] = []) {
  return countSample(CORNER_SAMPLE, { ...cornerGrid, ...overrides }, convention, excluded);
}

describe('几何变换', () => {
  it('局部/样片坐标往返一致', () => {
    const g: GridConfig = { ox: 120, oy: 80, angleDeg: 37, cell: 72, cols: 5, rows: 4 };
    for (const [u, v] of [[0, 0], [360, 288], [12.5, -8], [200, 100]] as const) {
      const p = localToSample(g, u, v);
      const back = sampleToLocal(g, p.x, p.y);
      expect(back.u).toBeCloseTo(u, 9);
      expect(back.v).toBeCloseTo(v, 9);
    }
  });

  it('顺时针 90° 时列方向指向屏幕下方', () => {
    const g: GridConfig = { ox: 100, oy: 100, angleDeg: 90, cell: 80, cols: 2, rows: 2 };
    const p = localToSample(g, 80, 0);
    expect(p.x).toBeCloseTo(100, 9);
    expect(p.y).toBeCloseTo(180, 9);
  });
});

describe('样片一: 格角/公共边归属规则 (口径一)', () => {
  const r = runCorner();

  it('内部公共角归右下方格且边界类型正确', () => {
    expect(assign(r, 'P001').centerCell?.key).toBe('2,2');
    expect(assign(r, 'P001').boundary).toBe('corner');
    expect(assign(r, 'P002').centerCell?.key).toBe('4,3');
    expect(assign(r, 'P003').centerCell?.key).toBe('6,5');
    expect(assign(r, 'P004').centerCell?.key).toBe('1,1');
  });

  it('只压公共竖线归右格, 只压公共横线归下格', () => {
    expect(assign(r, 'P010').centerCell?.key).toBe('3,1');
    expect(assign(r, 'P010').boundary).toBe('vertical-line');
    expect(assign(r, 'P011').centerCell?.key).toBe('4,3');
    expect(assign(r, 'P011').boundary).toBe('horizontal-line');
    expect(assign(r, 'P012').centerCell?.key).toBe('7,4');
    expect(assign(r, 'P012').boundary).toBe('horizontal-line');
  });

  it('网格外框 T 形交点与外框角归唯一内侧格', () => {
    expect(assign(r, 'P005').centerCell?.key).toBe('8,0'); // 上外框 + 竖线 k=8
    expect(assign(r, 'P005').boundary).toBe('outer-line');
    expect(assign(r, 'P006').centerCell?.key).toBe('9,4'); // 右外框 + 横线 l=4
    expect(assign(r, 'P008').centerCell?.key).toBe('0,6'); // 左下外框角
    expect(assign(r, 'P008').boundary).toBe('outer-corner');
    expect(assign(r, 'P009').centerCell?.key).toBe('9,6'); // 右下外框角
    expect(assign(r, 'P009').boundary).toBe('outer-corner');
  });

  it('双压点 P007(样片外框底边 × 网格底外框/竖线) 有明确唯一去处', () => {
    const a = assign(r, 'P007');
    expect(a.dualBoundary).toBe(true);
    expect(a.frameRelation).toBe('frame-line');
    expect(a.centerCell?.key).toBe('5,6');
    expect(a.rule).toContain('第 6 列');
    expect(a.rule).toContain('第 7 行');
  });

  it('压样片外框但不在格线上的点给出框关系', () => {
    const a = assign(r, 'P013');
    expect(a.frameRelation).toBe('crosses-frame');
    expect(a.centerCell?.key).toBe('9,6');
    expect(a.dualBoundary).toBe(false);
  });

  it('网格覆盖外的点不归属任何格', () => {
    expect(assign(r, 'P014').centerCell).toBeNull();
    expect(assign(r, 'P014').boundary).toBe('outside-grid');
    expect(assign(r, 'P015').centerCell).toBeNull();
    expect(assign(r, 'P015').frameRelation).toBe('outside');
    // 两个设计点在网格外; 固定种子散点也可能有少量落在网格覆盖外
    expect(r.totals.outsideGridPoints).toBeGreaterThanOrEqual(2);
  });

  it('每个在网格内的点恰好计入一个格, 格归属总数闭合', () => {
    const sumCenter = [...r.cells.values()].reduce((n, c) => n + c.centerPointIds.length, 0);
    expect(sumCenter).toBe(r.totals.centerAssignedPoints);
    expect(r.totals.centerAssignedPoints + r.totals.outsideGridPoints).toBe(r.totals.pointCount);
    // P002 与 P011 同归 C5·R4 (key 4,3)
    const cell = r.cells.get('4,3')!;
    expect(cell.centerPointIds).toContain('P002');
    expect(cell.centerPointIds).toContain('P011');
  });

  it('默认网格下样片一 70 格全部在样片范围内且无勾除', () => {
    expect(r.totals.observedCells).toBe(70);
    expect(r.totals.excludedCells).toBe(0);
    expect(r.totals.outOfRangeCells).toBe(0);
    expect(r.totals.observedZeroCells).toBeGreaterThan(0);
  });
});

describe('口径二: 整圆入格', () => {
  const r = runCorner({}, 'whole');

  it('所有压格线/格角的设计点都不能整圆入格', () => {
    for (const id of ['P001', 'P002', 'P003', 'P004', 'P005', 'P006', 'P007', 'P008', 'P009', 'P010', 'P011', 'P012']) {
      const a = assign(r, id);
      expect(a.counted).toBe(false);
      expect(a.countedCell).toBeNull();
      expect(a.wholeReason).toBeTruthy();
    }
    // P013 圆越过网格底线, 也不计
    expect(assign(r, 'P013').counted).toBe(false);
  });

  it('真正位于格内且半径足够小的圆整颗计入; 与格线相切按闭区间算入', () => {
    const g = cornerGrid;
    const ok = locateWholeCircle(g, 40, 40, 5);
    expect(ok.cell).toEqual({ col: 0, row: 0 });
    const tangent = locateWholeCircle(g, 40, 40, 40); // 半径恰为半格, 四边相切
    expect(tangent.cell).toEqual({ col: 0, row: 0 });
    const tooBig = locateWholeCircle(g, 40, 40, 41);
    expect(tooBig.cell).toBeNull();
    expect(tooBig.reason).toContain('越过');
  });

  it('整圆口径计入点数严格少于圆心口径', () => {
    const rc = runCorner({}, 'center');
    expect(r.totals.countedPoints).toBeLessThan(rc.totals.countedPoints);
    expect(r.totals.wholeRejectedPoints).toBeGreaterThan(0);
  });
});

describe('样片二: 跨到框外与超出范围', () => {
  const r = countSample(CROSSFRAME_SAMPLE, crossGrid, 'center', []);

  it('默认网格末行 8 格格心在样片外框外 -> 超出范围, 其余 40 格已观察', () => {
    expect(r.totals.outOfRangeCells).toBe(8);
    expect(r.totals.observedCells).toBe(40);
    for (let c = 0; c < 8; c += 1) {
      expect(r.cells.get(`${c},5`)!.status).toBe('out-of-range');
    }
    expect(r.cells.get('0,4')!.status).toBe('observed');
  });

  it('跨框点的归属与框关系', () => {
    expect(assign(r, 'P001').centerCell?.key).toBe('7,1');
    expect(assign(r, 'P001').frameRelation).toBe('crosses-frame');
    expect(assign(r, 'P002').centerCell?.key).toBe('7,2');
    expect(assign(r, 'P002').frameRelation).toBe('crosses-frame');
    expect(assign(r, 'P003').centerCell?.key).toBe('2,5');
    expect(assign(r, 'P004').frameRelation).toBe('outside');
    expect(assign(r, 'P004').centerCell?.key).toBe('4,5');
    expect(assign(r, 'P006').centerCell?.key).toBe('7,5');
    expect(assign(r, 'P008').centerCell?.key).toBe('3,3');
    expect(assign(r, 'P008').boundary).toBe('corner');
    expect(assign(r, 'P009').centerCell?.key).toBe('4,2');
    expect(assign(r, 'P009').boundary).toBe('vertical-line');
  });

  it('整圆口径下 P001/P002 完整落在网格格内(与样片框无关), P007 跨线不计', () => {
    const rw = countSample(CROSSFRAME_SAMPLE, crossGrid, 'whole', []);
    expect(assign(rw, 'P001').countedCell?.key).toBe('7,1');
    expect(assign(rw, 'P002').countedCell?.key).toBe('7,2');
    expect(assign(rw, 'P007').counted).toBe(false);
    expect(assign(rw, 'P007').wholeReason).toContain('越过');
    // 落在超出范围格内的点仍有归属记录, 但格状态为超出范围
    expect(assign(rw, 'P004').countedCell?.key).toBe('4,5');
    expect(assign(rw, 'P004').cellStatus).toBe('out-of-range');
  });
});

describe('排除区按格号保留', () => {
  it('勾除格号后状态为未观察; 换网格配置后同一格号仍被排除', () => {
    const r1 = runCorner({}, 'center', ['2,2']);
    expect(r1.cells.get('2,2')!.status).toBe('excluded');
    expect(r1.totals.excludedCells).toBe(1);
    // P001 的底层归属仍记录在该格, 供清单/对比追溯
    expect(r1.cells.get('2,2')!.centerPointIds).toContain('P001');

    const r2 = runCorner({ ox: 140, oy: 90, angleDeg: 6, cell: 84 }, 'center', ['2,2']);
    expect(r2.cells.get('2,2')!.status).toBe('excluded');
    expect(r2.excluded).toEqual(['2,2']);
  });
});

describe('两次对比归因', () => {
  it('能自动找到变化最大格并把 P001 归为离开点, 原因覆盖三类', () => {
    const a = runCorner({}, 'center', []);
    const b = runCorner({ ox: 124, oy: 92, angleDeg: 3, cell: 80 }, 'whole', ['2,2']);
    const cmp = buildCompare(a, b);
    expect(cmp.topKey).not.toBeNull();
    const diff = cmp.diffs.get('2,2')!;
    expect(diff).toBeTruthy();
    expect(diff.causes.map((c) => c.cause)).toContain('exclusion');
    const leavingIds = diff.leaving.map((t) => t.pointId);
    expect(leavingIds).toContain('P001');
    const p001 = diff.traces.find((t) => t.pointId === 'P001')!;
    expect(p001.causes.length).toBeGreaterThan(0);
    // 进出集合与成员标记一致
    for (const t of diff.entering) expect(t.inB).toBe(true);
    for (const t of diff.leaving) expect(t.inA).toBe(true);
  });

  it('完全相同的两次计数没有变化格', () => {
    const a = runCorner();
    const b = runCorner();
    const cmp = buildCompare(a, b);
    expect(cmp.changedCellCount).toBe(0);
  });
});

describe('导出产物可重算', () => {
  const r = runCorner();

  it('逐点 CSV 含表头、双压点行与规则文本', () => {
    const csv = buildAttributionCsv(r);
    const lines = csv.split('\r\n');
    expect(lines[0]).toContain('点编号');
    expect(lines[0]).toContain('当前口径-计入格号');
    const p007 = lines.find((l) => l.startsWith('P007,'))!;
    expect(p007).toContain('5,6');
    expect(p007).toContain('是');
    expect(p007).toContain('是'); // 双压标记列
    const cellCsv = buildCellCountsCsv(r);
    expect(cellCsv).toContain('格号');
    expect(cellCsv.split('\r\n').length).toBe(71); // 表头 + 70 格
  });

  it('SVG 格图自包含且内嵌复核元数据与规则', () => {
    const { svg, width, height } = buildGridSvg(CORNER_SAMPLE, r);
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('dotgrid-review-data');
    expect(svg).toContain('P007');
    expect(svg).toContain(RULE_TEXT.slice(0, 12));
    expect(width).toBeGreaterThan(CORNER_SAMPLE.width);
    expect(height).toBeGreaterThan(CORNER_SAMPLE.height);
    // 每个格的数字都出现在图中(至少若干关键格)
    expect(svg).toContain('>0<');
  });

  it('SVG 行号表头按行错开(回归字符串拼接导致坐标非法)', () => {
    const { svg } = buildGridSvg(CORNER_SAMPLE, r);
    const ys = [...svg.matchAll(/<text x="98\.0" y="([\d.]+)"[^>]*>R\d+<\/text>/g)].map((m) => m[1]);
    expect(ys).toHaveLength(7);
    expect(new Set(ys).size).toBe(7);
    // metadata 用 CDATA 包裹原生 JSON, 可直接 JSON.parse 重算
    const m = svg.match(/<metadata[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/metadata>/);
    expect(m).toBeTruthy();
    const meta = JSON.parse(m![1]);
    expect(meta.cells).toHaveLength(70);
    expect(meta.assignments.find((a: { id: string }) => a.id === 'P007').centerCell).toBe('5,6');
  });

  it('locateCenter 对任意整数网格的格线交点满足唯一归属不变量', () => {
    for (const cell of [40, 60, 80, 90]) {
      const g: GridConfig = { ox: 0, oy: 0, angleDeg: 0, cell, cols: 6, rows: 5 };
      for (let k = 0; k <= 6; k += 1) {
        for (let l = 0; l <= 5; l += 1) {
          const loc = locateCenter(g, k * cell, l * cell);
          expect(loc.inGrid).toBe(true);
          expect(loc.col).toBeGreaterThanOrEqual(0);
          expect(loc.col).toBeLessThan(6);
          expect(loc.row).toBeGreaterThanOrEqual(0);
          expect(loc.row).toBeLessThan(5);
        }
      }
    }
  });
});
