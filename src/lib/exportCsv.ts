import type { Bucket, Segment, WindowRange } from '../types';
import { fmtTimeFull, KIND_LABEL } from './core';

interface ExportOpts {
  granularityMin: 15 | 60;
  splitMode: 'long' | 'split';
  hideEst: boolean;
}

/** 生成窗口核对表 CSV 并触发下载 */
export function exportWindowCsv(
  rooms: Array<{ label: string; segments: Segment[]; items: Bucket[] }>,
  win: WindowRange,
  opts: ExportOpts,
) {
  const a = Math.min(win.a, win.b);
  const b = Math.max(win.a, win.b);
  const lines: string[] = [
    '# 用电读数核对表(虚构教学数据)',
    `# 窗口: ${fmtTimeFull(a)} ~ ${fmtTimeFull(b)}`,
    `# 口径: 粒度=${opts.granularityMin}分钟, 模式=${opts.splitMode === 'long' ? '保留长区间' : '均匀拆分'}, 隐藏估算=${opts.hideEst ? '是' : '否'}`,
    '房间,块开始,块结束,类型,用量(kWh),平均功率(kW),是否估算,来源读数区间',
  ];

  for (const room of rooms) {
    for (const it of room.items) {
      if (it.endMs <= a || it.startMs >= b) continue;
      if (opts.hideEst && it.estimated) continue;
      lines.push(
        [
          room.label,
          fmtTimeFull(it.startMs),
          fmtTimeFull(it.endMs),
          KIND_LABEL[it.kind],
          it.usage.toFixed(3),
          it.avgPower.toFixed(3),
          it.estimated ? '是' : '否',
          it.segmentId.replace('->', ' → '),
        ].join(','),
      );
    }
    // 不可算的段(换表/倒退)也列入核对表, 便于说明空档原因
    for (const s of room.segments) {
      if (s.usage != null) continue;
      if (s.endMs <= a || s.startMs >= b) continue;
      lines.push(
        [
          room.label,
          fmtTimeFull(s.startMs),
          fmtTimeFull(s.endMs),
          KIND_LABEL[s.kind],
          '',
          '',
          '',
          s.id.replace('->', ' → '),
        ].join(','),
      );
    }
  }

  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const aEl = document.createElement('a');
  aEl.href = url;
  aEl.download = `核对表_${fmtTimeFull(a).replace(/[: ]/g, '-')}.csv`;
  aEl.click();
  URL.revokeObjectURL(url);
}
