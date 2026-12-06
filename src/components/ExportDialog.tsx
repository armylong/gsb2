import { useEffect, useMemo, useState } from 'react';
import { CHARACTERS, CLASSROOM_PACK } from '../data/characters';
import {
  buildDetailsCsv,
  buildDetailsJson,
  buildPracticeHtml,
  packCoverage,
  summarizeSessions,
} from '../lib/export';
import { downloadBlob, openHtmlForPrint, nowStamp } from '../lib/storage';
import type { SessionMap } from '../types';

interface ExportDialogProps {
  open: boolean;
  sessions: SessionMap;
  onClose: () => void;
  onLoadPack: () => void;
  notify: (text: string, kind?: 'info' | 'ok' | 'warn') => void;
}

export function ExportDialog({ open, sessions, onClose, onLoadPack, notify }: ExportDialogProps) {
  const [selected, setSelected] = useState<string[]>(['wang', 'cong']);

  const coverage = useMemo(() => packCoverage(sessions), [sessions]);
  const summaries = useMemo(() => summarizeSessions(sessions), [sessions]);

  useEffect(() => {
    if (open) {
      const withRecords = summarizeSessions(sessions).map((s) => s.charId);
      setSelected(Array.from(new Set([...CLASSROOM_PACK.map((p) => p.charId), ...withRecords])));
    }
  }, [open, sessions]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const stamp = nowStamp();
  const doDownloadSheet = () => {
    if (selected.length === 0) {
      notify('请至少选择一个要编入练习稿的字', 'warn');
      return;
    }
    const html = buildPracticeHtml(selected, sessions);
    downloadBlob(`笔顺对照练习稿-${stamp}.html`, html, 'text/html');
    notify('练习稿 HTML 已导出（含编号格与核对明细，可离线打开打印）', 'ok');
  };
  const doPrint = () => {
    if (selected.length === 0) {
      notify('请至少选择一个要编入练习稿的字', 'warn');
      return;
    }
    openHtmlForPrint(buildPracticeHtml(selected, sessions, { autoPrint: true }));
    notify('已在新标签打开练习稿，可直接打印或另存为 PDF', 'ok');
  };
  const doCsv = () => {
    if (summaries.length === 0) {
      notify('当前还没有核对记录，请先比划或载入课堂示例', 'warn');
      return;
    }
    downloadBlob(`笔顺核对明细-${stamp}.csv`, buildDetailsCsv(sessions), 'text/csv');
    notify('核对明细 CSV 已导出（含两套解释的逐笔判定）', 'ok');
  };
  const doJson = () => {
    if (summaries.length === 0) {
      notify('当前还没有核对记录，请先比划或载入课堂示例', 'warn');
      return;
    }
    downloadBlob(`笔顺核对明细-${stamp}.json`, buildDetailsJson(sessions), 'application/json');
    notify('核对明细 JSON 已导出（含原始轨迹）', 'ok');
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="导出练习稿与核对明细">
        <div className="modal-head">
          <h2>导出练习稿与核对明细</h2>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">✕</button>
        </div>

        <div className="modal-body">
          <div className="pack-coverage">
            <div className="coverage-item">
              <span className={coverage.wangEarly ? 'cov-ok' : 'cov-miss'}>{coverage.wangEarly ? '✓' : '○'}</span>
              课堂示例一：<b>王 · 收尾过早</b>
              <span className="muted">{coverage.wangEarly ? '已在本次核对中' : '尚未载入'}</span>
            </div>
            <div className="coverage-item">
              <span className={coverage.congSwap ? 'cov-ok' : 'cov-miss'}>{coverage.congSwap ? '✓' : '○'}</span>
              课堂示例二：<b>从 · 笔序可交换</b>
              <span className="muted">{coverage.congSwap ? '已在本次核对中' : '尚未载入'}</span>
            </div>
            <button className="btn primary small" onClick={onLoadPack}>
              一键载入课堂示例包（王 + 从）
            </button>
          </div>

          <h3 className="modal-section-title">练习稿收录的字（带编号田字格 + 两套解释对照）</h3>
          <div className="char-select-grid">
            {CHARACTERS.map((c) => (
              <label key={c.id} className={`char-check ${selected.includes(c.id) ? 'checked' : ''}`}>
                <input type="checkbox" checked={selected.includes(c.id)} onChange={() => toggle(c.id)} />
                <span className="char-check-hanzi">{c.char}</span>
                <span className="char-check-meta">{c.pinyin} · {c.title.split(' · ')[0]}</span>
              </label>
            ))}
          </div>

          <h3 className="modal-section-title">本次核对记录</h3>
          {summaries.length === 0 ? (
            <p className="muted">暂无记录。手动比划或载入示例后，明细会包含每笔在解释甲 / 解释乙下的判定。</p>
          ) : (
            <ul className="session-summary">
              {summaries.map((s) => (
                <li key={s.charId}>
                  <b>{s.char}</b> · {s.count} 笔{s.sampleTitles.length > 0 ? ` · ${s.sampleTitles.join('；')}` : ' · 手动比划'}
                </li>
              ))}
            </ul>
          )}

          <div className="export-actions">
            <button className="btn primary" onClick={doDownloadSheet}>⬇ 导出练习稿（HTML 一页式）</button>
            <button className="btn" onClick={doPrint}>🖨 打印 / 另存 PDF</button>
            <button className="btn" onClick={doCsv}>⬇ 核对明细 CSV</button>
            <button className="btn" onClick={doJson}>⬇ 明细 JSON（含轨迹）</button>
          </div>
          <p className="export-note">
            导出的 HTML 为自包含文件：第一部分是带编号的练习稿（A4 排版、可手写），第二部分是同段比划在两套解释下的逐笔核对明细；CSV/JSON 便于老师存档或二次分析。
          </p>
        </div>
      </div>
    </div>
  );
}
