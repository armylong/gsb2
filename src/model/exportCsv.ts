import type { Project } from './types';
import { buildCells } from './timeline';

function csvEscape(value: string): string {
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function drawingName(project: Project, drawingId?: string): string {
  if (!drawingId) return '';
  return project.drawings.find((d) => d.id === drawingId)?.name ?? drawingId;
}

/**
 * 逐帧清单（给拍摄同事）：
 * 每帧一行，标清每条轨用哪张画、是延用还是留空、跟画备注与拍板提示。
 */
export function exportFrameList(project: Project): string {
  const cellsByTrack = buildCells(project);
  const header = [
    '帧号',
    '时间码(秒)',
    ...project.tracks.map((t) => `${t.name}·画面`),
    ...project.tracks.map((t) => `${t.name}·状态`),
    '拍摄备注(跟画)',
    '拍板提示(钉帧号)',
  ];

  const lines: string[] = [header.map(csvEscape).join(',')];

  for (let f = 0; f < project.frameCount; f++) {
    const timecode = (f / project.fps).toFixed(3);
    const pictures: string[] = [];
    const states: string[] = [];
    const notes: string[] = [];

    for (const trackCells of cellsByTrack) {
      const cell = trackCells[f];
      if (cell.kind === 'drawing') {
        pictures.push(drawingName(project, cell.drawingId));
        states.push(cell.held ? '延用上一张' : '换画');
        if (!cell.held && cell.note) notes.push(cell.note);
      } else if (cell.kind === 'empty') {
        pictures.push('—');
        states.push('明确留空');
      } else {
        pictures.push('—');
        states.push('未排');
      }
    }

    const clap = project.clappers
      .filter((c) => c.frame === f)
      .map((c) => c.label)
      .join(' / ');

    lines.push(
      [
        String(f + 1),
        timecode,
        ...pictures,
        ...states,
        notes.join(' / '),
        clap,
      ]
        .map(csvEscape)
        .join(','),
    );
  }

  // BOM 让 Excel 正确识别 UTF-8 中文
  return '﻿' + lines.join('\n');
}

export function downloadFrameList(project: Project): void {
  const csv = exportFrameList(project);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${project.name || '曝光表'}-逐帧清单.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
