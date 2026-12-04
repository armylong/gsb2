import { useRef, useState } from 'react';
import { useWorkspace } from '../workspace';
import { BUILTIN_SAMPLES } from '../lib/samples';
import { DELIMITER_CANDIDATES, delimiterLabel } from '../lib/csv';
import type { SourceId } from '../lib/model';
import { Badge, Button, Modal, Select, cx } from './ui';
import { RawInspect } from './RawInspect';

export function LoadStep() {
  const { loadBuiltin, notify } = useWorkspace();
  return (
    <div>
      <div className="card" style={{ marginBottom: 18 }}>
        <div className="card-body" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 420px', minWidth: 260 }}>
            <strong style={{ fontSize: 14.5 }}>先把两份原稿摊开，再谈少行</strong>
            <p className="hint-text" style={{ marginTop: 4 }}>
              常见的「算总数少几行」大多不是计算问题：引号里的换行被当成行、空白行、分隔符猜错导致整列错位、
              重名列选错列。这里所有解析都在浏览器本地完成，原稿文本只读、不会被修改。
            </p>
          </div>
          <Button
            variant="primary"
            size="lg"
            onClick={() => {
              loadBuiltin('A');
              loadBuiltin('B');
              notify('两份内置样稿已载入：甲稿逗号+重复列名，乙稿分号+前置列', 'success');
            }}
          >
            <IconSpark />
            一键载入两份样稿
          </Button>
        </div>
      </div>

      <div className="sources-grid">
        <SourceCard id="A" />
        <SourceCard id="B" />
      </div>
    </div>
  );
}

function SourceCard({ id }: { id: SourceId }) {
  const {
    sources,
    parsed,
    guesses,
    loadBuiltin,
    loadFile,
    pasteText,
    clearSource,
    changeEncoding,
    setDelimiterOverride,
  } = useWorkspace();
  const source = sources[id];
  const result = parsed[id];
  const guess = guesses[id];
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteDraft, setPasteDraft] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [customDelim, setCustomDelim] = useState('~');

  const sample = BUILTIN_SAMPLES[id];
  const hasText = source.rawText.length > 0;
  const override = source.delimiterOverride;
  const delimSelectValue =
    override === null ? '__auto__' : DELIMITER_CANDIDATES.some((c) => c.value === override) ? override : '__custom__';

  const onPickFile = async (file: File | undefined) => {
    if (!file) return;
    await loadFile(id, file);
  };

  const onClear = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      window.setTimeout(() => setConfirmClear(false), 3000);
      return;
    }
    clearSource(id);
    setConfirmClear(false);
  };

  return (
    <section className="card source-card" id={`source-card-${id}`}>
      <div className="source-head">
        <div className={cx('source-letter', id === 'A' ? 'letter-a' : 'letter-b')}>{id}</div>
        <div className="source-title-wrap">
          <div className="source-title">
            {sample.title}
            {hasText ? <Badge tone="green">已载入</Badge> : <Badge tone="neutral">未载入</Badge>}
            {override !== null && <Badge tone="amber">分隔符手动</Badge>}
          </div>
          <div className="source-file">{source.fileName ?? '支持内置样稿 / 选择 .csv/.txt/.tsv 文件 / 直接粘贴'}</div>
        </div>
      </div>

      <div className="source-toolbar">
        <Button variant="primary" onClick={() => loadBuiltin(id)}>
          <IconDoc /> 载入内置样稿
        </Button>
        <Button onClick={() => fileInputRef.current?.click()}>
          <IconUpload /> 选择文件
        </Button>
        <Button onClick={() => { setPasteDraft(''); setPasteOpen(true); }}>
          <IconPaste /> 粘贴内容
        </Button>
        <Button variant="ghost" size="sm" onClick={onClear} disabled={!hasText}>
          {confirmClear ? '再点一次确认清空' : '清空'}
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,.txt,.tsv,text/csv,text/plain"
          style={{ display: 'none' }}
          onChange={(e) => {
            void onPickFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>

      {hasText && (
        <>
          <div className="source-config-row">
            <div className="config-item">
              <label className="field-label" htmlFor={`delim-${id}`}>分隔符</label>
              <Select
                id={`delim-${id}`}
                value={delimSelectValue}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === '__auto__') setDelimiterOverride(id, null);
                  else if (v === '__custom__') setDelimiterOverride(id, customDelim);
                  else setDelimiterOverride(id, v);
                }}
              >
                <option value="__auto__">自动猜测（当前：{guess ? delimiterLabel(guess.delimiter) : '—'}）</option>
                {DELIMITER_CANDIDATES.map((c) => (
                  <option key={c.key} value={c.value}>{c.label} — {c.hint}</option>
                ))}
                <option value="__custom__">自定义字符…</option>
              </Select>
            </div>
            {delimSelectValue === '__custom__' && (
              <div className="config-item" style={{ flex: '0 0 110px' }}>
                <label className="field-label" htmlFor={`custom-delim-${id}`}>自定义分隔符</label>
                <input
                  id={`custom-delim-${id}`}
                  className="select"
                  style={{ fontFamily: 'var(--mono)' }}
                  value={customDelim}
                  maxLength={4}
                  onChange={(e) => {
                    setCustomDelim(e.target.value);
                    if (e.target.value.length > 0) setDelimiterOverride(id, e.target.value);
                  }}
                />
              </div>
            )}
            <div className="config-item" style={{ flex: '0 0 130px' }}>
              <label className="field-label" htmlFor={`enc-${id}`}>文件编码</label>
              <Select id={`enc-${id}`} value={source.encoding} onChange={(e) => changeEncoding(id, e.target.value as 'utf-8' | 'gbk')}>
                <option value="utf-8">UTF-8</option>
                <option value="gbk">GBK / GB18030</option>
              </Select>
            </div>
            <div className="config-item grow">
              <div className="delim-status">
                {override === null ? (
                  <>
                    <span className="badge badge-teal">自动识别</span>
                    猜测为「{guess ? delimiterLabel(guess.delimiter) : '—'}」，各行字段数一致性{' '}
                    {guess ? `${Math.round((guess.details[0]?.consistency ?? 0) * 100)}%` : '—'}
                  </>
                ) : (
                  <>
                    <span className="badge badge-amber">手动覆盖</span>
                    已按「{delimiterLabel(override)}」重新解析；自动猜测是「{guess ? delimiterLabel(guess.delimiter) : '—'}」。
                    原稿保持原样，<button type="button" className="btn btn-ghost btn-sm" style={{ padding: '0 4px' }} onClick={() => setDelimiterOverride(id, null)}>恢复自动</button>
                  </>
                )}
              </div>
            </div>
          </div>

          {result && (
            <div className="stat-chips">
              <span className="chip">物理行 <b>{result.physicalLines.length}</b></span>
              <span className="chip">逻辑记录 <b>{result.records.length}</b></span>
              <span className="chip chip-purple">多行引号 <b>{result.multilineRecordIndexes.length}</b> 条</span>
              <span className="chip chip-warn">空白行 <b>{result.blankLineNumbers.length}</b> 处</span>
              <span className="chip chip-teal">列数 <b>{result.records.find((r) => !r.isBlankLine)?.fields.length ?? 0}</b></span>
              {result.hadBom && <span className="chip">已去 BOM</span>}
            </div>
          )}

          <RawInspect sourceId={id} />
        </>
      )}

      {!hasText && (
        <div style={{ padding: '0 18px 18px' }}>
          <div className="notice notice-info">
            <span className="notice-icon"><IconInfo /></span>
            <div>
              <strong>这份样稿专门埋了真实手工表的典型问题：</strong>
              <div style={{ marginTop: 4 }}>{sample.summary}</div>
              <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {sample.trickyPoints.map((t) => (
                  <Badge key={t} tone="purple">{t}</Badge>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      <Modal open={pasteOpen} onClose={() => setPasteOpen(false)} title={`粘贴内容到稿 ${id}（${sample.title}）`} width={760}>
        <p className="hint-text" style={{ marginBottom: 10 }}>
          直接把表格文本粘贴进来（支持带引号的多行字段）。内容只保存在本页浏览器状态中，不会上传。
          载入后仍可手动改分隔符，粘贴的原文不会被改写。
        </p>
        <textarea
          className="paste-textarea"
          placeholder={'日期,样品号,读数,备注\n2026-05-08,S-001,12.4,"备注里有\n换行"'}
          value={pasteDraft}
          onChange={(e) => setPasteDraft(e.target.value)}
          autoFocus
        />
        <div className="modal-foot">
          <Button onClick={() => setPasteOpen(false)}>取消</Button>
          <Button
            variant="primary"
            disabled={pasteDraft.trim().length === 0}
            onClick={() => {
              pasteText(id, pasteDraft);
              setPasteOpen(false);
            }}
          >
            载入粘贴内容
          </Button>
        </div>
      </Modal>
    </section>
  );
}

function IconDoc() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M9 1.5H4.5A1.5 1.5 0 003 3v10a1.5 1.5 0 001.5 1.5h7A1.5 1.5 0 0013 13V5.5L9 1.5z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M9 1.5v4h4M5.5 9h5M5.5 11.5h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function IconUpload() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 10.5V2.5M8 2.5L4.8 5.7M8 2.5l3.2 3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.5 10v2A1.5 1.5 0 004 13.5h8a1.5 1.5 0 001.5-1.5v-2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function IconPaste() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="3.5" y="3.5" width="9" height="10.5" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M6 3.5a2 2 0 014 0M6.5 7.5h3M6.5 10h3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function IconSpark() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 1.5l1.5 4.2L13.7 7l-4.2 1.5L8 12.7 6.5 8.5 2.3 7l4.2-1.3L8 1.5z" fill="currentColor" />
      <path d="M12.5 10.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z" fill="currentColor" opacity="0.7" />
    </svg>
  );
}

function IconInfo() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ marginTop: 2 }} aria-hidden>
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 7v4M8 4.8v.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}
