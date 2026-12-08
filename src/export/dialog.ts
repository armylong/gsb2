// 导出面板（懒加载 chunk）。
// 仅在用户首次点击“保存 / 导出印痕”时由 main/preview 动态 import，
// 因此预览入口与导出依赖（本模块 + 管线 + Worker）在初始生产包中完全分离。
import {
  DEFAULT_QUALITY,
  SIZE_PRESETS,
  formatBytes,
  formatExtension,
  sanitizeFilename,
} from '../config';
import type {
  CropRect,
  DownloadRecord,
  EngineId,
  ExportParams,
  ImageFormatId,
  JobState,
  WaxAppState,
} from '../types';
import { JobGeneration, isExportCanceled } from './job-token';
import { startWorkerExport } from './worker-client';
import { startLegacyExport } from './legacy-exporter';
import type { ExportRunner } from './runner';
import { showToast } from '../toast';
import { perfMark } from '../perf/probe';
import type { StaleSelfTestResult } from '../types';

export interface DialogContext {
  source: HTMLImageElement;
  getCrop: () => CropRect;
}

const ENGINE_LABEL: Record<EngineId, string> = {
  worker: 'Worker 分片（推荐）',
  legacy: '主线程同步（旧版对照）',
};

let dialogBuilt = false;
let closeDialogFn: (() => void) | null = null;

export async function openExportDialog(ctx: DialogContext): Promise<void> {
  if (!dialogBuilt) {
    buildDialog(ctx);
    dialogBuilt = true;
  }
  const overlay = document.getElementById('export-dialog')!;
  overlay.classList.add('is-open');
  overlay.setAttribute('aria-hidden', 'false');
  const appState = window.__WAX_STATE__;
  appState.dialogOpen = true;
  // 打开面板不立即加载 Worker；Worker 只在点击开始导出后才创建。
  const startBtn = document.getElementById('btn-export-start') as HTMLButtonElement;
  startBtn.focus({ preventScroll: true });
  perfMark('export-dialog-open');
}

export function closeExportDialog(): void {
  closeDialogFn?.();
}

function buildDialog(ctx: DialogContext): void {
  const appState: WaxAppState = window.__WAX_STATE__;
  const root = document.getElementById('dialog-root')!;
  root.innerHTML = `
    <div class="dialog-overlay" id="export-dialog" role="dialog" aria-modal="true" aria-labelledby="export-dialog-title" aria-hidden="true">
      <div class="dialog-card">
        <header class="dialog-header">
          <div>
            <h2 id="export-dialog-title">导出蜡版印痕</h2>
            <p class="muted small">文件名、尺寸与压缩设置仅在保存时需要；导出期间仍可回到预览调整选区。</p>
          </div>
          <button type="button" class="icon-btn" id="dlg-close" aria-label="关闭导出面板">✕</button>
        </header>

        <div class="dialog-body">
          <fieldset class="form-block">
            <legend>导出管线（两版对照）</legend>
            <div class="seg-grid" role="radiogroup" aria-label="导出管线">
              <label class="seg-opt">
                <input type="radio" name="export-engine" value="worker" ${appState.engine === 'worker' ? 'checked' : ''} />
                <span class="seg-text">
                  <strong>Worker 分片 <em class="tag-good">新版</em></strong>
                  <small>后台线程分带处理，进度可取消，生成时页面仍可操作</small>
                </span>
              </label>
              <label class="seg-opt">
                <input type="radio" name="export-engine" value="legacy" ${appState.engine === 'legacy' ? 'checked' : ''} />
                <span class="seg-text">
                  <strong>主线程同步 <em class="tag-bad">旧版</em></strong>
                  <small>整图同步处理 + 同步编码，生成期间按钮会冻结</small>
                </span>
              </label>
            </div>
          </fieldset>

          <div class="form-block">
            <label class="field-label" for="export-filename">文件名</label>
            <div class="filename-row">
              <input type="text" id="export-filename" class="text-input" maxlength="80" value="wax-rubbing" autocomplete="off" spellcheck="false" />
              <span class="ext-suffix" id="export-ext-suffix">.jpg</span>
            </div>
          </div>

          <fieldset class="form-block">
            <legend>导出尺寸（两种明确尺寸）</legend>
            <div class="size-grid" role="radiogroup" aria-label="导出尺寸">
              ${SIZE_PRESETS.map(
                (p, i) => `
                <label class="size-opt${i === 0 ? ' is-selected' : ''}">
                  <input type="radio" name="export-preset" value="${p.id}" ${i === 0 ? 'checked' : ''} />
                  <span class="size-text">
                    <strong>${p.label}</strong>
                    <small>${p.width}×${p.height} · ${((p.width * p.height) / 1e6).toFixed(1)}MP${p.id === 'a4-hd' ? ' · 源图原分辨率' : ' · 高清的 1/2'}</small>
                  </span>
                </label>`,
              ).join('')}
            </div>
          </fieldset>

          <fieldset class="form-block">
            <legend>压缩设置</legend>
            <div class="compress-row">
              <label class="field-label" for="export-format">格式</label>
              <select id="export-format" class="text-input select-input">
                <option value="image/jpeg" selected>JPEG（有损，体积小）</option>
                <option value="image/webp">WebP（有损，同质量更小）</option>
                <option value="image/png">PNG（无损，体积大）</option>
              </select>
            </div>
            <div class="quality-row" id="export-quality-row">
              <label class="field-label" for="export-quality">质量 <output id="export-quality-value">85%</output></label>
              <input type="range" id="export-quality" min="30" max="100" step="1" value="85" />
            </div>
          </fieldset>

          <div class="progress-block" id="export-progress" data-status="idle" hidden>
            <div class="progress-head">
              <span id="export-phase">等待开始…</span>
              <span id="export-progress-pct">0%</span>
            </div>
            <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="export-progress-track">
              <div class="progress-fill" id="export-progress-fill"></div>
            </div>
            <div class="progress-meta" id="export-job-text"></div>
          </div>

          <div class="result-box" id="export-result" hidden>
            <div class="result-line" id="export-result-text"></div>
            <button type="button" class="btn btn-secondary btn-small" id="export-redownload">再次下载该结果</button>
          </div>
          <div class="error-box" id="export-error" hidden></div>
        </div>

        <footer class="dialog-footer">
          <div class="footer-status" id="export-footer-status">设置好文件名、尺寸与压缩后开始导出。</div>
          <div class="footer-actions">
            <button type="button" class="btn btn-ghost" id="btn-export-cancel" disabled>取消</button>
            <button type="button" class="btn btn-secondary" id="btn-export-restart" hidden>用新设置重新导出</button>
            <button type="button" class="btn btn-primary" id="btn-export-start">开始导出</button>
          </div>
        </footer>
      </div>
    </div>
  `;

  // ---------- 元素引用 ----------
  const overlay = document.getElementById('export-dialog')!;
  const closeBtn = document.getElementById('dlg-close') as HTMLButtonElement;
  const filenameInput = document.getElementById('export-filename') as HTMLInputElement;
  const extSuffix = document.getElementById('export-ext-suffix') as HTMLElement;
  const formatSelect = document.getElementById('export-format') as HTMLSelectElement;
  const qualityInput = document.getElementById('export-quality') as HTMLInputElement;
  const qualityValue = document.getElementById('export-quality-value') as HTMLOutputElement;
  const qualityRow = document.getElementById('export-quality-row') as HTMLElement;
  const progressBlock = document.getElementById('export-progress') as HTMLElement;
  const progressFill = document.getElementById('export-progress-fill') as HTMLElement;
  const progressPct = document.getElementById('export-progress-pct') as HTMLElement;
  const progressTrack = document.getElementById('export-progress-track') as HTMLElement;
  const phaseText = document.getElementById('export-phase') as HTMLElement;
  const jobText = document.getElementById('export-job-text') as HTMLElement;
  const resultBox = document.getElementById('export-result') as HTMLElement;
  const resultText = document.getElementById('export-result-text') as HTMLElement;
  const redownloadBtn = document.getElementById('export-redownload') as HTMLButtonElement;
  const errorBox = document.getElementById('export-error') as HTMLElement;
  const footerStatus = document.getElementById('export-footer-status') as HTMLElement;
  const startBtn = document.getElementById('btn-export-start') as HTMLButtonElement;
  const cancelBtn = document.getElementById('btn-export-cancel') as HTMLButtonElement;
  const restartBtn = document.getElementById('btn-export-restart') as HTMLButtonElement;
  const engineRadios = Array.from(
    overlay.querySelectorAll<HTMLInputElement>('input[name="export-engine"]'),
  );
  const presetRadios = Array.from(
    overlay.querySelectorAll<HTMLInputElement>('input[name="export-preset"]'),
  );

  // ---------- 任务状态与代际防护 ----------
  const generation = new JobGeneration();
  let activeRunner: ExportRunner | null = null;
  let activeJob: JobState | null = null;
  let lastDownload: { blob: Blob; filename: string } | null = null;
  let returnFocus: HTMLElement | null = null;

  function currentEngine(): EngineId {
    return (engineRadios.find((r) => r.checked)?.value as EngineId) ?? appState.engine;
  }

  function readParams(): ExportParams {
    const presetId = presetRadios.find((r) => r.checked)?.value ?? SIZE_PRESETS[0].id;
    const preset = SIZE_PRESETS.find((p) => p.id === presetId) ?? SIZE_PRESETS[0];
    const format = formatSelect.value as ImageFormatId;
    const quality = Number(qualityInput.value) / 100 || DEFAULT_QUALITY;
    return {
      filename: sanitizeFilename(filenameInput.value || 'wax-rubbing'),
      presetId: preset.id,
      width: preset.width,
      height: preset.height,
      crop: ctx.getCrop(),
      format,
      quality: format === 'image/png' ? 1 : quality,
    };
  }

  function syncCompressionUI(): void {
    const isPng = formatSelect.value === 'image/png';
    qualityInput.disabled = isPng;
    qualityRow.classList.toggle('is-disabled', isPng);
    qualityValue.textContent = isPng ? '无损' : `${qualityInput.value}%`;
    extSuffix.textContent = `.${formatExtension(formatSelect.value)}`;
  }

  function markFormDirty(): void {
    if (activeJob?.status === 'running') {
      restartBtn.hidden = false;
    }
  }

  function renderProgress(job: JobState): void {
    const pct = Math.round(job.progress * 100);
    progressFill.style.width = `${pct}%`;
    progressPct.textContent = `${pct}%`;
    progressTrack.setAttribute('aria-valuenow', String(pct));
    phaseText.textContent = job.phase;
    jobText.textContent = `任务 #${job.id} · ${ENGINE_LABEL[job.engine]} · ${job.width}×${job.height} · ${job.filename}`;
    progressBlock.dataset.status = job.status;
  }

  function setRunningUI(running: boolean): void {
    startBtn.disabled = running;
    cancelBtn.disabled = !running;
    if (!running) restartBtn.hidden = true;
    footerStatus.textContent = running ? '正在导出：可查看进度、取消，或调整设置后重新导出。' : '设置好文件名、尺寸与压缩后开始导出。';
  }

  function showError(message: string): void {
    errorBox.textContent = `导出失败：${message}`;
    errorBox.hidden = false;
  }

  function commitDownload(blob: Blob, params: ExportParams, job: JobState, sha256: string): DownloadRecord {
    const filename = `${params.filename}.${formatExtension(params.format)}`;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 120_000);

    const record: DownloadRecord = {
      jobId: job.id,
      filename,
      bytes: blob.size,
      width: params.width,
      height: params.height,
      format: params.format,
      quality: params.quality,
      engine: job.engine,
      at: Date.now(),
      sha256,
    };
    appState.downloads.push(record);
    lastDownload = { blob, filename };
    return record;
  }

  async function startJob(): Promise<void> {
    const params = readParams();
    const engine = currentEngine();
    const id = generation.next();
    const now = performance.now();
    const job: JobState = {
      id,
      engine,
      status: 'running',
      phase: '排队中',
      progress: 0,
      presetId: params.presetId,
      width: params.width,
      height: params.height,
      format: params.format,
      quality: params.quality,
      filename: params.filename,
      startedAt: now,
      progressSamples: [{ t: now, progress: 0, phase: '开始' }],
    };
    activeJob = job;
    appState.job = job;
    restartBtn.hidden = true;
    resultBox.hidden = true;
    errorBox.hidden = true;
    progressBlock.hidden = false;
    progressBlock.dataset.status = 'running';
    setRunningUI(true);
    renderProgress(job);
    perfMark(`job-${id}-start-${engine}-${params.presetId}`);

    const onProgress = (progress: number, phase: string): void => {
      if (appState.job !== job) return; // 旧任务的回调不得再写当前 UI
      job.progress = Math.max(job.progress, Math.min(0.999, progress));
      job.phase = phase;
      job.progressSamples.push({ t: performance.now(), progress: job.progress, phase });
      if (job.progressSamples.length > 400) job.progressSamples.shift();
      renderProgress(job);
    };

    const runner: ExportRunner =
      engine === 'worker'
        ? startWorkerExport(params, ctx.source, onProgress)
        : startLegacyExport(params, ctx.source, onProgress);
    activeRunner = runner;

    try {
      const outcome = await runner.promise;
      if (!generation.isLatest(id)) {
        // 过期任务（被取消或被新任务取代）的结果：丢弃，绝不触发下载。
        job.status = 'stale';
        job.finishedAt = performance.now();
        job.elapsedMs = job.finishedAt - job.startedAt;
        perfMark(`job-${id}-stale-discarded`);
        return;
      }
      const record = commitDownload(outcome.blob, params, job, outcome.sha256);
      job.status = 'done';
      job.progress = 1;
      job.phase = '完成，已触发下载';
      job.finishedAt = performance.now();
      job.elapsedMs = outcome.elapsedMs;
      job.bytes = record.bytes;
      job.sha256 = outcome.sha256;
      job.downloadName = record.filename;
      renderProgress(job);
      resultText.innerHTML = '';
      const line = document.createElement('div');
      line.className = 'result-line-main';
      line.textContent = `已生成并下载：${record.filename}`;
      const meta = document.createElement('div');
      meta.className = 'result-line-meta';
      meta.textContent = `${record.width}×${record.height} · ${formatBytes(record.bytes)} · ${record.format}${record.format === 'image/jpeg' || record.format === 'image/webp' ? ` · 质量 ${Math.round(record.quality * 100)}%` : ''} · 用时 ${(outcome.elapsedMs / 1000).toFixed(2)}s`;
      resultText.append(line, meta);
      resultBox.hidden = false;
      perfMark(`job-${id}-done-download`);
      showToast(`导出完成：${record.filename}（${formatBytes(record.bytes)}）`, 'success');
    } catch (error) {
      if (isExportCanceled(error) || !generation.isLatest(id)) {
        job.status = 'canceled';
        job.phase = '已取消';
        job.finishedAt = performance.now();
        job.elapsedMs = job.finishedAt - job.startedAt;
        progressBlock.dataset.status = 'canceled';
        perfMark(`job-${id}-canceled`);
      } else {
        job.status = 'error';
        job.error = error instanceof Error ? error.message : String(error);
        job.phase = '失败';
        progressBlock.dataset.status = 'error';
        showError(job.error);
        perfMark(`job-${id}-error`);
      }
    } finally {
      if (activeJob === job) {
        activeJob = null;
        activeRunner = null;
        setRunningUI(false);
      }
    }
  }

  function cancelActive(): void {
    const job = activeJob;
    if (!job || job.status !== 'running') return;
    generation.invalidate(); // 使该代际任何晚到结果失效
    activeRunner?.cancel();
    job.status = 'canceled';
    job.phase = '已取消';
    job.finishedAt = performance.now();
    job.elapsedMs = job.finishedAt - job.startedAt;
    progressBlock.dataset.status = 'canceled';
    renderProgress(job);
    activeJob = null;
    activeRunner = null;
    setRunningUI(false);
    perfMark(`job-${job.id}-cancel-click`);
    showToast('已取消当前导出', 'info');
  }

  // ---------- 事件绑定 ----------
  startBtn.addEventListener('click', () => {
    void startJob();
  });
  cancelBtn.addEventListener('click', cancelActive);
  restartBtn.addEventListener('click', () => {
    // 改完尺寸/设置后重新导出：先作废旧任务，再用当前表单开新任务。
    cancelActive();
    void startJob();
  });
  closeBtn.addEventListener('click', () => closeExportDialog());
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closeExportDialog();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && overlay.classList.contains('is-open')) closeExportDialog();
  });

  filenameInput.addEventListener('input', markFormDirty);
  formatSelect.addEventListener('change', () => {
    syncCompressionUI();
    markFormDirty();
  });
  qualityInput.addEventListener('input', () => {
    syncCompressionUI();
    markFormDirty();
  });
  presetRadios.forEach((radio) =>
    radio.addEventListener('change', () => {
      presetRadios.forEach((r) => r.closest('.size-opt')?.classList.toggle('is-selected', r.checked));
      markFormDirty();
    }),
  );
  engineRadios.forEach((radio) =>
    radio.addEventListener('change', () => {
      const engine = currentEngine();
      appState.engine = engine;
      document.dispatchEvent(new CustomEvent('wax:engine-change', { detail: { engine } }));
      markFormDirty();
    }),
  );
  redownloadBtn.addEventListener('click', () => {
    if (!lastDownload) return;
    const url = URL.createObjectURL(lastDownload.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = lastDownload.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
  });

  closeDialogFn = () => {
    if (activeJob?.status === 'running') cancelActive();
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    appState.dialogOpen = false;
    if (returnFocus && document.contains(returnFocus)) returnFocus.focus({ preventScroll: true });
  };
  // 记录打开按钮作为关闭后的焦点归还目标（由 openExportDialog 调用前无法拿到，这里用当前焦点）。
  returnFocus = document.activeElement as HTMLElement | null;

  syncCompressionUI();

  // 供基准脚本调用的真实代际防护自检（跑的就是本模块的 JobGeneration）。
  if (window.__WAX__) {
    window.__WAX__.exportApi = {
      async selftestStaleGuard(): Promise<StaleSelfTestResult> {
        const gen = new JobGeneration();
        const committed: number[] = [];
        const discarded: number[] = [];
        const order: number[] = [];
        const submit = (id: number): void => {
          order.push(id);
          if (gen.isLatest(id)) committed.push(id);
          else discarded.push(id);
        };
        const jobA = gen.next(); // 1：旧的大图任务
        const jobB = gen.next(); // 2：改尺寸后的新任务（新一代）
        submit(jobB); // 新任务先完成 → 下载
        submit(jobA); // 旧任务晚到 → 必须丢弃
        return { committed, discarded, order };
      },
    };
  }
}
