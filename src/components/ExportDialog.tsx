import { useMemo } from 'react';
import type { Project } from '../model/types';
import { downloadFrameList, exportFrameList } from '../model/exportCsv';

interface ExportDialogProps {
  project: Project;
  onClose: () => void;
}

/** 导出给拍摄同事的逐帧清单（CSV），并在弹窗里预览 */
export function ExportDialog({ project, onClose }: ExportDialogProps) {
  const csv = useMemo(() => exportFrameList(project), [project]);
  const rows = useMemo(() => csv.replace(/^﻿/, '').split('\n').map((line) => line.split(',')), [csv]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <h3>逐帧清单 · {project.name}</h3>
        <p className="hint">
          {project.frameCount} 帧 @ {project.fps}fps，总时长 {(project.frameCount / project.fps).toFixed(2)} 秒。
          状态列区分「换画 / 延用上一张 / 明确留空 / 未排」。
        </p>
        <div className="csv-preview">
          <table className="conflict-table">
            <thead>
              <tr>
                {rows[0].map((h, i) => (
                  <th key={i}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(1).map((cells, ri) => (
                <tr key={ri}>
                  {cells.map((c, ci) => (
                    <td key={ci}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>关闭</button>
          <button className="btn btn-primary" onClick={() => downloadFrameList(project)}>
            下载 CSV
          </button>
        </div>
      </div>
    </div>
  );
}
