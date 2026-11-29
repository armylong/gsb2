import type { FrameSource, Routine, Timeline, Vec } from '../types';
import { directionWord, samePos } from './geometry';
import { getFormation, getSegment, nameOf, resolveFormation } from './timeline';

export const sourceLabel = (s: FrameSource): string =>
  s === 'shared' ? '公用段' : s === 'override' ? '单独改动' : '终点互换';

// ---------- ASCII 简图 ----------

const GRID_W = 15;
const GRID_H = 9;

function emptyGrid(): string[][] {
  return Array.from({ length: GRID_H }, () => Array.from({ length: GRID_W }, () => '·'));
}

function toCell(pos: Vec): { c: number; r: number } {
  const c = Math.round(((pos.x + 1) / 2) * (GRID_W - 1));
  // y=+1 台后 -> 顶部第 0 行; y=-1 台口 -> 底部
  const r = Math.round(((1 - pos.y) / 2) * (GRID_H - 1));
  return { c: Math.max(0, Math.min(GRID_W - 1, c)), r: Math.max(0, Math.min(GRID_H - 1, r)) };
}

function gridToString(grid: string[][]): string {
  const head = '   ' + Array.from({ length: GRID_W }, (_, i) => (i === 0 ? '←舞台左' : '')).join('');
  const lines = grid.map((row, r) => {
    const tag = r === 0 ? '台后 ' : r === GRID_H - 1 ? '台口 ' : '     ';
    return tag + row.join(' ');
  });
  lines.push('        ' + '舞台右→'.padStart(GRID_W * 2 - 8, ' '));
  return head + '\n' + lines.join('\n');
}

export function formationSketch(routine: Routine, positions: Record<string, Vec>): string {
  const grid = emptyGrid();
  for (const [dancerId, pos] of Object.entries(positions)) {
    const { c, r } = toCell(pos);
    grid[r][c] = dancerId;
  }
  return gridToString(grid);
}

function dancerSketch(points: { pos: Vec | null; label: string }[]): string {
  const grid = emptyGrid();
  const onStage = points.filter((p) => p.pos) as { pos: Vec; label: string }[];
  for (let i = 0; i < onStage.length; i++) {
    const { c, r } = toCell(onStage[i].pos);
    const ch = i === 0 ? '①' : i === onStage.length - 1 ? '⓿' : '○';
    grid[r][c] = ch;
  }
  return gridToString(grid);
}

// ---------- 每人路线条目 ----------

interface RouteRow {
  globalBeat: number;
  label: string;
  pos: Vec | null;
  source: FrameSource;
  status: string;
  /** 该状态/位置持续到第几拍(含) */
  untilBeat: number;
}

function buildRouteRows(routine: Routine, timeline: Timeline, passId: string, dancerId: string): RouteRow[] {
  const frames = timeline.frames.filter((f) => f.passId === passId);
  const raw = frames.map((frame) => {
    const df = frame.dancers[dancerId];
    return {
      globalBeat: frame.globalBeat,
      label: frame.label,
      pos: df?.pos ?? null,
      source: df?.source ?? ('shared' as FrameSource),
      rawStatus: df?.status ?? 'off',
      status:
        df?.status === 'entering' ? '入场' : df?.status === 'exiting' ? '退场' : df?.status === 'off' ? '台下' : '在台',
    };
  });

  // 合并连续相同(位置+状态)的帧,记录持续拍数
  const rows: RouteRow[] = [];
  for (const r of raw) {
    const last = rows[rows.length - 1];
    if (last && samePos(last.pos, r.pos) && last.status === r.status) {
      last.untilBeat = r.globalBeat;
    } else {
      rows.push({ ...r, untilBeat: r.globalBeat });
    }
  }
  return rows;
}

const fmtPos = (p: Vec | null): string => (p ? `(${p.x.toFixed(2)}, ${p.y.toFixed(2)})` : '台下');

export function buildExportText(routine: Routine, timeline: Timeline): string {
  const out: string[] = [];
  out.push('========================================');
  out.push(' 集体舞队形核对 · 排练导出');
  out.push(` 生成时间:${new Date().toLocaleString('zh-CN')}`);
  out.push(` 人数:${routine.dancers.length}  队形:${routine.formations.length}  过渡段:${routine.segments.length}  遍次:${routine.passes.length}`);
  out.push(' 方位约定:舞台左/右以演员面向观众为准,与台下观看方向无关');
  out.push('========================================');

  // 队形简图
  out.push('\n## 公用队形(简图,台口在下)');
  for (const formation of routine.formations) {
    out.push(`\n【${formation.name}】保持 ${formation.holdBeats} 拍`);
    out.push(formationSketch(routine, formation.positions));
  }

  // 每遍
  for (const pass of routine.passes) {
    out.push('\n----------------------------------------');
    out.push(`## ${pass.name} (${pass.id})`);

    // 单独调整清单
    const overrides = pass.overrides.filter((o) => Object.keys(o.positions).length > 0 || o.swap);
    if (overrides.length === 0 && pass.exits.length === 0 && pass.entries.length === 0) {
      out.push('本遍完全沿用公用段安排。');
    } else {
      for (const o of overrides) {
        const formation = getFormation(routine, o.formationId);
        for (const [dancerId, pos] of Object.entries(o.positions)) {
          out.push(`- [单独改动] ${nameOf(routine, dancerId)} 在《${formation.name}》的站位改为 ${fmtPos(pos)}`);
        }
        if (o.swap) {
          out.push(`- [终点互换] 《${formation.name}》中 ${o.swap[0]} 与 ${o.swap[1]} 终点互换`);
        }
      }
      for (const e of pass.exits) {
        const seg = getSegment(routine, e.segmentId);
        const bd = routine.boundaries.find((b) => b.id === e.boundaryId);
        out.push(
          `- [退场] ${nameOf(routine, e.dancerId)} 在《${seg.name}》第 ${e.atBeat} 拍起不再参与` +
            (bd ? `,从「${bd.name}」离台` : '(未指定退场边界)'),
        );
      }
      for (const e of pass.entries) {
        const seg = getSegment(routine, e.segmentId);
        const bd = routine.boundaries.find((b) => b.id === e.boundaryId);
        out.push(
          `- [入场] ${nameOf(routine, e.dancerId)} 在《${seg.name}》第 ${e.atBeat} 拍` +
            (bd ? `从「${bd.name}」回到台上` : '(入口边界缺失!)'),
        );
      }
      // 缺入口警告
      const missing = timeline.warnings.filter((w) => w.passId === pass.id);
      for (const w of missing) {
        out.push(`- [警告·${w.kind === 'missing-entry' ? '缺入口安排' : '入口问题'}] ${w.message}`);
      }
    }

    // 冲突
    const conflicts = timeline.conflicts.filter((c) => c.passId === pass.id);
    if (conflicts.length > 0) {
      out.push('\n本遍同拍过近(需现场调整):');
      for (const c of conflicts) {
        out.push(
          `- 第 ${c.globalBeat} 拍 · ${c.frameLabel}:${nameOf(routine, c.a)} 与 ${nameOf(routine, c.b)} 距离 ${c.distance.toFixed(2)}`,
        );
      }
    }

    // 每人
    out.push('\n-- 每人拍表与走位 --');
    const passFrames = timeline.frames.filter((f) => f.passId === pass.id);
    for (const dancer of routine.dancers) {
      const rows = buildRouteRows(routine, timeline, pass.id, dancer.id);
      out.push(`\n■ ${dancer.name}`);
      // 真实在台拍数:逐帧统计非台下状态
      const onBeatCount = passFrames.filter((f) => f.dancers[dancer.id]?.pos != null).length;
      out.push(`  在台拍数:${onBeatCount} / ${passFrames.length} 拍`);
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const next = rows[i + 1];
        const span = row.untilBeat > row.globalBeat ? `(至第${row.untilBeat}拍)` : '';
        let line = `  第${row.globalBeat}拍${span} ${row.label} [${row.status}] 位置${fmtPos(row.pos)}`;
        if (row.pos && next?.pos) {
          line += ` → 向「${directionWord(row.pos, next.pos)}」走 (${sourceLabel(row.source)})`;
        } else if (row.pos && next && !next.pos) {
          line += ` → 之后在台下`;
        } else if (!row.pos && next?.pos) {
          line += ` → 准备入场`;
        } else {
          line += ` (${sourceLabel(row.source)})`;
        }
        out.push(line);
      }
      const sketchPts = rows.map((r) => ({ pos: r.pos, label: r.label }));
      if (sketchPts.some((r) => r.pos)) {
        out.push('  走位简图(①起点 ⓿落点 ○途经):');
        out.push(
          dancerSketch(sketchPts)
            .split('\n')
            .map((l) => '  ' + l)
            .join('\n'),
        );
      }
    }

    // 沿用情况:本遍队形中仍来自公用段的位置数量
    out.push('\n来源核对:');
    for (const formation of routine.formations) {
      const resolved = resolveFormation(routine, pass, formation.id);
      const total = Object.keys(resolved.positions).length;
      const shared = Object.values(resolved.sources).filter((s) => s === 'shared').length;
      const swapped = Object.values(resolved.sources).filter((s) => s === 'swap').length;
      const overridden = Object.values(resolved.sources).filter((s) => s === 'override').length;
      out.push(
        `- 《${formation.name}》共 ${total} 个站位:公用段 ${shared}、单独改动 ${overridden}、终点互换 ${swapped}`,
      );
    }
  }

  out.push('\n========================================');
  out.push(' 导出结束');
  return out.join('\n');
}
