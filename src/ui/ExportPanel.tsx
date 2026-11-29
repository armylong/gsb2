import { useEffect, useState } from 'react';
import type { RetentionRule } from '../core/types';
import { retentionLabel } from '../core/format';
import { Badge, IconButton } from './components';
import { DownloadIcon, FolderIcon, SaveIcon, SparkIcon } from './icons';

interface ExportPanelProps {
  rules: RetentionRule[];
  includedCount: number;
  selectedOccurrences: number;
  excludedOccurrences: number;
  staleCount: number;
  markdown: string;
  draftName: string;
  version: number;
  savedAt: string | null;
  onSave: () => void;
  onReopen: () => void;
  onDownload: () => void;
}

export function ExportPanel({
  rules,
  includedCount,
  selectedOccurrences,
  excludedOccurrences,
  staleCount,
  markdown,
  draftName,
  version,
  savedAt,
  onSave,
  onReopen,
  onDownload,
}: ExportPanelProps) {
  const [showPreview, setShowPreview] = useState(false);
  const [copied, setCopied] = useState(false);
  const follow = rules.filter((r) => r.kind === 'follow');
  const fixed = rules.filter((r) => r.kind === 'fixed');

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="export-panel">
      <div className="export-head">
        <div>
          <h2>保存 · 导出 · 维持选择的规则</h2>
          <span className="column-sub">
            导出时会写明：以后课本多一张，哪些章节会跟着发出去
          </span>
        </div>
        <span className="export-version">课本 v{version}</span>
      </div>

      <div className="retention-grid">
        <div className="retention-card retention-card-follow">
          <span className="retention-card-title">
            <SparkIcon /> 整章跟随（{follow.length}）
          </span>
          {follow.length === 0 ? (
            <p className="retention-empty">还没有整章勾选的章节</p>
          ) : (
            <ul>
              {follow.slice(0, 4).map((rule) => (
                <li key={rule.chapterKey}>
                  {rule.courseTitle} · {rule.chapterTitle}
                  {rule.excludedSections.length > 0 && (
                    <small>新卡落进已排除的 {rule.excludedSections.join('、')} 仍不发</small>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="retention-desc">以后追加到这些章节的新卡会自动进入清单。</p>
        </div>
        <div className="retention-card retention-card-fixed">
          <span className="retention-card-title">
            <FolderIcon /> 固定清单（{fixed.length}）
          </span>
          {fixed.length === 0 ? (
            <p className="retention-empty">还没有只勾一批具体卡片的情况</p>
          ) : (
            <ul>
              {fixed.slice(0, 4).map((rule) => (
                <li key={rule.chapterKey}>
                  {rule.courseTitle} · {rule.chapterTitle}
                  {rule.notes
                    .filter((note) => note.includes('固定'))
                    .map((note) => (
                      <small key={note}>{note}</small>
                    ))}
                </li>
              ))}
            </ul>
          )}
          <p className="retention-desc">只保留当时选中的那几张，以后新增不跟发。</p>
        </div>
      </div>

      <div className="export-summary">
        <span>
          本次发送 <b>{includedCount}</b> 张图 · 覆盖 <b>{selectedOccurrences}</b> 处引用
        </span>
        <span>
          排除 <b>{excludedOccurrences}</b> 处引用
          {staleCount > 0 && <em> · {staleCount} 处属于另一版本</em>}
        </span>
      </div>

      <div className="export-actions">
        <button type="button" className="btn btn-primary" onClick={onSave}>
          <SaveIcon /> 保存草稿
        </button>
        <button type="button" className="btn btn-ghost" onClick={onReopen}>
          <FolderIcon /> 重新打开
        </button>
        <button type="button" className="btn btn-ghost" onClick={onDownload}>
          <DownloadIcon /> 发送清单 .md
        </button>
        <button type="button" className="btn btn-ghost" onClick={copy}>
          {copied ? '已复制' : '复制清单'}
        </button>
        <button type="button" className="btn btn-link" onClick={() => setShowPreview((v) => !v)}>
          {showPreview ? '收起预览' : '预览导出内容'}
        </button>
      </div>
      {savedAt && (
        <p className="export-saved">
          已保存到本机浏览器：{new Date(savedAt).toLocaleString('zh-CN')} · 草稿「{draftName}」重开后会恢复选择
        </p>
      )}
      {showPreview && <pre className="export-preview">{markdown}</pre>}
      <div className="export-rules-table">
        {rules.map((rule) => (
          <div key={rule.chapterKey} className="rule-line">
            <Badge tone={rule.kind === 'follow' ? 'accent' : 'muted'}>{retentionLabel(rule.kind)}</Badge>
            <span className="rule-name">
              {rule.courseTitle} · {rule.chapterTitle}
            </span>
            <span className="rule-notes">{rule.notes.join('；')}</span>
          </div>
        ))}
        {rules.length === 0 && <p className="retention-empty">当前草稿没有任何选择，导出清单会是空的。</p>}
      </div>
      <div className="export-foot">
        <IconButton label="导出说明" onClick={() => setShowPreview((v) => !v)}>
          <DownloadIcon />
        </IconButton>
        导出文件会同时包含「已采用的来源」「未采用的来源」「以后是否跟发」三块，发给老师即可复查。
      </div>
    </div>
  );
}
