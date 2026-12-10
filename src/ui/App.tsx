import { useCallback, useEffect, useRef, useState } from 'react';
import type { RiskAction, RiskItem, SanitizeResult } from '../sanitizer/types';
import { ACTION_LABELS } from '../sanitizer/risks';
import { sanitizeSvg } from '../sanitizer/sanitize';
import { HOSTILE_SAMPLES, SAFE_SAMPLES, SAMPLES, type Sample } from '../samples';
import { mountSvg, type MountMode, type MountHandle } from '../runtime/mount';
import { findResidue, runBatch, type BatchOutcome } from '../runtime/batch';
import '../styles.css';

const MODE_LABELS: Record<MountMode, string> = {
  dom: '隔离 iframe（DOM 渲染）',
  img: '位图通道（img/blob）',
};

function uidFor(sampleId: string): string {
  return `s-${sampleId.replace(/[^a-z0-9]/gi, '').slice(0, 20)}`;
}

export function App() {
  const [selected, setSelected] = useState<string>('safe-sign');
  const [draft, setDraft] = useState<string>(SAFE_SAMPLES[0]?.source ?? '');
  const [mode, setMode] = useState<MountMode>('dom');
  const [result, setResult] = useState<SanitizeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Set<RiskAction>>(new Set());
  const [batch, setBatch] = useState<BatchOutcome | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [sizes, setSizes] = useState<{ width: number; height: number } | null>(null);
  const [zoom, setZoom] = useState(1);

  const frameHost = useRef<HTMLDivElement>(null);
  const imgHost = useRef<HTMLDivElement>(null);
  const frameHandle = useRef<MountHandle | null>(null);
  const imgHandle = useRef<MountHandle | null>(null);


  const runSanitize = useCallback((source: string, id: string) => {
    setError(null);
    setPreviewError(null);
    try {
      const output = sanitizeSvg(source, { uid: uidFor(id) });
      setResult(output);
      if (!output.ok) setError(output.blockedReason ?? '被拦截');
    } catch (cause) {
      setResult(null);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    runSanitize(draft, selected);
  }, [draft, selected, runSanitize]);

  // Mount both preview channels whenever the sanitized markup or mode changes.
  useEffect(() => {
    frameHandle.current?.dispose();
    imgHandle.current?.dispose();
    frameHandle.current = null;
    imgHandle.current = null;
    setPreviewError(null);
    setSizes(null);
    if (!result?.ok || !result.svg) return;
    if (frameHost.current) {
      frameHandle.current = mountSvg({
        mode: 'dom',
        svg: result.svg,
        host: frameHost.current,
        onReady: (width, height) => setSizes({ width, height }),
        onError: (message) => setPreviewError(message),
      });
    }
    if (imgHost.current) {
      imgHandle.current = mountSvg({
        mode: 'img',
        svg: result.svg,
        host: imgHost.current,
        onError: (message) => setPreviewError(message),
      });
    }
    return () => {
      frameHandle.current?.dispose();
      imgHandle.current?.dispose();
    };
  }, [result, mode]);

  useEffect(() => {
    frameHandle.current?.setZoom?.(zoom);
  }, [zoom, result]);

  const applySample = (sample: Sample): void => {
    setSelected(sample.id);
    setDraft(sample.source);
  };

  const risks = result?.risks ?? [];
  const visibleRisks = filters.size === 0 ? risks : risks.filter((risk) => filters.has(risk.action));

  const toggleFilter = (action: RiskAction): void => {
    setFilters((previous) => {
      const next = new Set(previous);
      if (next.has(action)) next.delete(action);
      else next.add(action);
      return next;
    });
  };

  const runAll = async (): Promise<void> => {
    setBatchRunning(true);
    setBatch(null);
    try {
      const outcome = await runBatch(SAMPLES);
      setBatch(outcome);
    } finally {
      setBatchRunning(false);
    }
  };

  const residue = result?.svg ? findResidue(result.svg) : [];
  const verdictOk = result?.ok === true && residue.length === 0;

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <h1>厂区安全标识 · SVG 净化与隔离预览</h1>
          <div className="sub">本地矢量文件先净化、再隔离渲染，脚本 / 外联 / 样式污染在此全部失效</div>
        </div>
        <div className="mode-switch" role="group" aria-label="预览通道">
          <button aria-pressed={mode === 'dom'} onClick={() => setMode('dom')}>主通道 · 独立 iframe</button>
          <button aria-pressed={mode === 'img'} onClick={() => setMode('img')}>回退 · 位图对比</button>
        </div>
      </header>

      <div className="workspace">
        <aside className="panel">
          <div className="panel-head">
            <span>样本库</span>
            <span className="chip">{SAMPLES.length} 项</span>
          </div>
          <div className="panel-body">
            <div className="sample-list">
              <div className="sample-group-title">合规样本</div>
              {SAFE_SAMPLES.map((sample) => (
                <button
                  key={sample.id}
                  className="sample-button"
                  aria-pressed={selected === sample.id}
                  onClick={() => applySample(sample)}
                >
                  <span className="name">{sample.title}</span>
                  <span className="meta">{sample.id}</span>
                </button>
              ))}
              <div className="sample-group-title">恶意样本</div>
              {HOSTILE_SAMPLES.map((sample) => (
                <button
                  key={sample.id}
                  className="sample-button"
                  aria-pressed={selected === sample.id}
                  onClick={() => applySample(sample)}
                >
                  <span className="name">{sample.title}</span>
                  <span className="meta">
                    <span className="chip high">{sample.tag}</span> {sample.id}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="editor">
            <textarea
              aria-label="待净化 SVG 源码"
              spellCheck={false}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <div className="editor-actions">
              <button className="btn primary" onClick={() => runSanitize(draft, selected)}>
                重新净化
              </button>
              <button
                className="btn"
                onClick={() => {
                  const fileInput = document.createElement('input');
                  fileInput.type = 'file';
                  fileInput.accept = '.svg,image/svg+xml';
                  fileInput.onchange = async () => {
                    const file = fileInput.files?.[0];
                    if (!file) return;
                    setSelected(`file-${file.name}`);
                    setDraft(await file.text());
                  };
                  fileInput.click();
                }}
              >
                载入本地 .svg
              </button>
              <button className="btn danger" onClick={runAll} disabled={batchRunning}>
                {batchRunning ? '批量检测中…' : '批量检测全部样本'}
              </button>
            </div>
          </div>
        </aside>

        <main className="stage">
          <div className="stage-toolbar">
            <span className={`verdict ${verdictOk ? 'ok' : 'bad'}`}>
              {result?.ok ? (residue.length === 0 ? '净化和隔离通过' : '输出仍有残留') : '输入被拦截'}
            </span>
            <span className="chip">uid {result?.uid ?? '—'}</span>
            <span className="zoom-control" role="group" aria-label="缩放">
              {[0.5, 1, 1.5, 2, 3].map((value) => (
                <button key={value} className="filter-btn" aria-pressed={zoom === value} onClick={() => setZoom(value)}>
                  {Math.round(value * 100)}%
                </button>
              ))}
            </span>
            {sizes && <span className="chip">渲染 {sizes.width}×{sizes.height}</span>}
            <span className="spacer" />
            <span className="chip">主通道 {mode === 'dom' ? MODE_LABELS.dom : MODE_LABELS.img}</span>
          </div>

          {!result?.ok ? (
            <div className="empty-stage">
              <p>{error ?? '无可渲染内容'}</p>
              <p>高风险文件不会进入渲染通道，仅保留下方风险明细供核对。</p>
            </div>
          ) : (
            <div className={`previews ${mode === 'img' ? 'compare' : 'single'}`}>
              <div className="preview-cell">
                <div className="preview-label">
                  <span>通道 A · 独立 iframe（DOM 渲染）</span>
                  <span className="chip">sandbox + CSP</span>
                </div>
                <div className="preview-host" ref={frameHost} />
              </div>
              <div className="preview-cell">
                <div className="preview-label">
                  <span>通道 B · 位图回退（img / blob）</span>
                  <span className="chip">不执行脚本</span>
                </div>
                <div className="preview-host" ref={imgHost} />
              </div>
            </div>
          )}
          {previewError && <div className="banner bad">{previewError}</div>}
          {batch && <BatchPanel outcome={batch} />}
        </main>

        <aside className="panel right-panel">
          <div className="panel-head">
            <span>净化报告</span>
            <span className="chip">{risks.length} 项</span>
          </div>
          <div className="panel-body">
            {!result && <div className="banner">尚未净化</div>}
            {result && (
              <>
                <div className="summary-grid">
                  <Stat k="输入字节" v={result.stats.inputBytes.toLocaleString()} />
                  <Stat k="输出字节" v={result.stats.outputBytes.toLocaleString()} />
                  <Stat k="元素数" v={result.stats.elementCount.toLocaleString()} />
                  <Stat k="移除元素" v={result.stats.droppedElements.toLocaleString()} />
                  <Stat k="CSS 规则" v={result.stats.styleRules.toLocaleString()} />
                  <Stat k="改写引用" v={result.stats.rewrittenReferences.toLocaleString()} />
                </div>
                {result.truncated && <div className="banner bad">风险条目数量已达上限，已折叠显示</div>}
                {residue.length > 0 && (
                  <div className="banner bad">输出仍命中残留特征：{residue.join('、')}</div>
                )}
                {result.ok && residue.length === 0 && (
                  <div className="banner ok">输出未命中任何脚本/外联/样式逃逸特征</div>
                )}

                <div className="risk-filters">
                  <button className="filter-btn" aria-pressed={filters.size === 0} onClick={() => setFilters(new Set())}>
                    全部 {risks.length}
                  </button>
                  {(['removed', 'rewritten', 'neutralized', 'blocked'] as RiskAction[]).map((action) => (
                    <button
                      key={action}
                      className="filter-btn"
                      aria-pressed={filters.has(action)}
                      onClick={() => toggleFilter(action)}
                    >
                      {ACTION_LABELS[action]} {risks.filter((risk) => risk.action === action).length}
                    </button>
                  ))}
                </div>

                <RiskList risks={visibleRisks} />
              </>
            )}
          </div>
        </aside>
      </div>

      <footer className="footer">
        <span>所有风险项均来自本地净化器，不依赖第三方库</span>
        <span>预览通道对外部资源零请求</span>
        <span>同名 id / class / keyframes 全部加 uid 命名空间</span>
      </footer>
    </div>
  );
}

function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div className="stat">
      <div className="k">{k}</div>
      <div className="v">{v}</div>
    </div>
  );
}

const SEVERITY_TEXT = { high: '高', medium: '中', low: '低', info: '提示' } as const;

function RiskList({ risks }: { risks: RiskItem[] }) {
  if (risks.length === 0) {
    return <div className="banner">当前筛选条件下没有风险项</div>;
  }
  return (
    <div className="risk-list">
      {risks.map((risk, index) => (
        <div key={`${risk.category}-${risk.element ?? ''}-${risk.attribute ?? ''}-${index}`} className={`risk-card ${risk.severity}`}>
          <div className="top">
            <span className={`chip ${risk.severity}`}>{SEVERITY_TEXT[risk.severity]}</span>
            <span className="title">{risk.label}</span>
            <span className="chip">{ACTION_LABELS[risk.action]}</span>
            {(risk.count ?? 1) > 1 && <span className="count-badge">×{risk.count}</span>}
          </div>
          <div className="detail">{risk.detail}</div>
          {(risk.element || risk.attribute) && (
            <div className="snippet">
              {risk.element ? `<${risk.element}>` : ''}
              {risk.attribute ? ` @${risk.attribute}` : ''}
            </div>
          )}
          {risk.snippet && <div className="snippet">{risk.snippet}</div>}
        </div>
      ))}
    </div>
  );
}

function BatchPanel({ outcome }: { outcome: BatchOutcome }) {
  const failed = outcome.entries.filter(
    (entry) => entry.group === 'hostile' && (entry.ok ? entry.risks === 0 : false),
  );
  const residue = outcome.entries.filter((entry) => entry.residue.length > 0);
  const allGood = failed.length === 0 && residue.length === 0 && outcome.networkRequests.length === 0 && outcome.scriptExecutions.length === 0;
  return (
    <div className="batch-diff">
      <div className={`banner ${allGood ? 'ok' : 'bad'}`}>
        批量检测 {outcome.entries.length} 项 · {outcome.totalMs} ms ·
        脚本执行 {outcome.scriptExecutions.length} · 外联请求 {outcome.networkRequests.length} ·
        输出残留 {residue.length} · 未识别恶意样本 {failed.length}
      </div>
      <div className="panel-body" style={{ maxHeight: 220 }}>
        <table className="batch-table">
          <thead>
            <tr>
              <th>样本</th>
              <th>结果</th>
              <th>风险</th>
              <th>耗时</th>
              <th>残留</th>
            </tr>
          </thead>
          <tbody>
            {outcome.entries.map((entry) => (
              <tr key={entry.id}>
                <td>{entry.id}</td>
                <td className={entry.ok ? 'pass' : 'fail'}>{entry.ok ? '通过' : '拦截'}</td>
                <td>{entry.risks}</td>
                <td>{entry.ms} ms</td>
                <td className={entry.residue.length ? 'fail' : 'pass'}>
                  {entry.residue.length ? entry.residue.join('、') : '无'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

