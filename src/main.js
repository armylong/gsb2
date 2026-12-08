import './styles.css';
import { TRACKS, getTrack } from './data/tracks.js';
import { PlayerService } from './services/player.js';
import { WaveformService } from './services/waveform.js';
import { WaveformView } from './ui/waveform-view.js';
import {
  mark, subscribe, getEvents, clearEvents,
  observeResources, observeLongTasks, observeFrameJank, summarize,
} from './services/timeline.js';

/* ---------------- DOM 引用 ---------------- */
const $ = (id) => document.getElementById(id);
const els = {
  trackList: $('track-list'),
  playerEmpty: $('player-empty'),
  playerBody: $('player-body'),
  playerTitle: $('player-title'),
  btnPlay: $('btn-play'),
  timeCurrent: $('time-current'),
  timeDuration: $('time-duration'),
  seekBar: $('seek-bar'),
  btnEdit: $('btn-edit'),
  editPanel: $('edit-panel'),
  editStatus: $('edit-status'),
  btnCloseEdit: $('btn-close-edit'),
  canvas: $('wave-canvas'),
  pauseSummary: $('pause-summary'),
  pauseList: $('pause-list'),
  timelineLog: $('timeline-log'),
  timelineSummary: $('timeline-summary'),
  btnClearLog: $('btn-clear-log'),
  btnToggleLog: $('btn-toggle-log'),
};

/* ---------------- 服务装配 ---------------- */
observeResources();
observeLongTasks();
observeFrameJank();

const player = new PlayerService();
const waveform = new WaveformService();
const waveView = new WaveformView(els.canvas);
waveView._onSeek = (ratio) => {
  player.seek(ratio);
};

const state = {
  selectedId: null,
  editOpen: false,
  // 当前波形视图对应曲目；只有它的结果允许上屏
  waveTrackId: null,
};

mark('ui', '应用启动（首屏仅含摘要数据，无音频请求）', { tracks: TRACKS.length });

/* ---------------- 展品列表 ---------------- */
function renderTrackList() {
  els.trackList.innerHTML = '';
  for (const t of TRACKS) {
    const li = document.createElement('li');
    li.className = 'track-item';
    li.dataset.testid = `track-${t.id}`;
    li.dataset.trackId = t.id;
    li.innerHTML = `
      <div class="track-name">
        <span>${t.exhibit}</span>
        <span class="track-voice">${t.voiceLabel}</span>
      </div>
      <div class="track-summary">${t.summary}</div>
      <div class="track-meta">${t.durationHint} · 摘要已就绪，音频按需加载</div>
    `;
    li.addEventListener('click', () => selectTrack(t.id));
    els.trackList.appendChild(li);
  }
}

function selectTrack(id) {
  const track = getTrack(id);
  if (!track) return;
  const previousId = state.selectedId;
  state.selectedId = id;

  document.querySelectorAll('.track-item').forEach((li) => {
    li.classList.toggle('active', li.dataset.trackId === id);
  });

  els.playerEmpty.hidden = true;
  els.playerBody.hidden = false;
  els.playerTitle.textContent = `${track.exhibit}（${track.voiceLabel}）`;
  els.btnPlay.textContent = '播放';

  // 普通试听：此刻才给 <audio> 设 src（preload=metadata，只拉头部）
  player.selectTrack(track);

  // 波形区开着时重选音频：旧任务带旧 jobId 被作废，新曲目重新分析
  if (state.editOpen) {
    mark('ui', '波形计算中重选音频', { from: previousId, to: id });
    state.waveTrackId = null;
    waveView.clear();
    renderPauseList([]);
    setEditStatus('新曲目已切换，正在重新计算波形…', '');
    void runAnalysis(track);
  }
}

/* ---------------- 播放控制 ---------------- */
els.btnPlay.addEventListener('click', () => player.toggle());
els.seekBar.addEventListener('input', () => {
  player.seek(Number(els.seekBar.value) / 1000);
});

player._onTimeUpdate = (current, duration) => {
  els.timeCurrent.textContent = fmtTime(current);
  if (Number.isFinite(duration) && duration > 0) {
    els.timeDuration.textContent = fmtTime(duration);
    els.seekBar.value = String(Math.round((current / duration) * 1000));
    if (state.editOpen && state.waveTrackId === state.selectedId) {
      waveView.setProgress(current / duration);
    }
  }
};
player._onStateChange = () => {
  els.timeDuration.textContent = fmtTime(player.duration);
};

// 播放按钮文案同步
setInterval(() => {
  els.btnPlay.textContent = player.isPlaying ? '暂停' : '播放';
}, 200);

/* ---------------- 波形编辑（找停顿） ---------------- */
els.btnEdit.addEventListener('click', async () => {
  if (!state.selectedId) return;
  state.editOpen = true;
  els.editPanel.hidden = false;
  mark('ui', '进入波形编辑（懒加载 worker 与分析产物）', { trackId: state.selectedId });
  const track = getTrack(state.selectedId);
  await runAnalysis(track);
});

els.btnCloseEdit.addEventListener('click', () => {
  state.editOpen = false;
  state.waveTrackId = null;
  els.editPanel.hidden = true;
  waveView.clear();
  // 关键：收起即销毁 worker，取消在途任务；峰值缓存保留，重开不重复解码
  waveform.shutdown();
  mark('ui', '收起波形区，试听继续，波形资源已释放', { trackId: state.selectedId });
});

async function runAnalysis(track) {
  const requestedId = track.id;
  state.waveTrackId = requestedId;
  const result = await waveform.analyze(track);

  // 回传后再次校验：期间若又切了曲目或收起面板，结果一律不上屏
  if (state.waveTrackId !== requestedId || !state.editOpen) {
    mark('worker', '结果到达但视图已不属于该曲目，丢弃不上屏', { trackId: requestedId });
    return;
  }

  if (result.aborted) {
    setEditStatus('该任务已被新选择取代。', 'aborted');
    return;
  }
  if (!result.ok) {
    setEditStatus(`波形分析失败：${result.error}`, 'error');
    return;
  }

  const { peaks, pauses, durationMs, decodeMs, cached } = result.result;
  waveView.setData({ peaks, pauses, durationMs });
  state.waveTrackId = requestedId;
  renderPauseList(pauses);
  setEditStatus(
    cached
      ? `缓存命中：未重复下载/解码（解码耗时参考 ${decodeMs}ms）`
      : `波形就绪：解码 ${decodeMs}ms，检测到 ${pauses.length} 处停顿`,
    'ready',
  );
  mark('ui', '峰值已上屏', {
    trackId: requestedId,
    cached: !!cached,
    buckets: peaks.length,
    pauses: pauses.length,
  });

  // 若该曲目正在播放，立即把播放头对齐到当前进度
  if (player.duration > 0 && state.selectedId === requestedId) {
    waveView.setProgress(player.currentTime / player.duration);
  }
}

function renderPauseList(pauses) {
  els.pauseList.innerHTML = '';
  if (!pauses.length) {
    els.pauseSummary.textContent = '未检测到明显停顿';
    return;
  }
  els.pauseSummary.textContent = `共 ${pauses.length} 处句间停顿（点击可跳转试听）：`;
  for (const p of pauses) {
    const li = document.createElement('li');
    li.textContent = `${fmtTime(p.start)} → ${fmtTime(p.end)}（${p.durationMs}ms）`;
    li.dataset.testid = 'pause-chip';
    li.addEventListener('click', () => {
      player.seekToSeconds(p.start);
      if (!player.isPlaying) player.play();
    });
    els.pauseList.appendChild(li);
  }
}

function setEditStatus(text, cls) {
  els.editStatus.textContent = text;
  // 独立状态类（ready/error/aborted），便于测试选择器与 CSS 精确匹配
  els.editStatus.className = cls ? `edit-status status-${cls}` : 'edit-status';
}

/* ---------------- 时间线面板 ---------------- */
function renderTimelineEntry(e) {
  const li = document.createElement('li');
  const kindClass = `k-${e.kind}`;
  const detail = Object.entries(e.detail)
    .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
  li.innerHTML = `
    <span class="t">+${e.t}ms</span>
    <span class="k ${kindClass}">${e.kind}</span>
    <span>${e.label}${detail ? ` <em style="color:#64748b">（${detail}）</em>` : ''}</span>
  `;
  els.timelineLog.appendChild(li);
  els.timelineLog.scrollTop = els.timelineLog.scrollHeight;
  renderSummary();
}
subscribe(renderTimelineEntry);

function renderSummary() {
  const s = summarize();
  const cache = waveform.getCacheStats();
  els.timelineSummary.innerHTML = `
    <span>音频下载 <b>${s.counts.download || 0}</b> 次 / <b>${(s.audioDownloadBytes / 1024).toFixed(1)}</b> KiB</span>
    <span>解码 <b>${s.decodeCount}</b> 次 / 共 <b>${s.decodeTotalMs}</b> ms（原生音频线程）</span>
    <span>主线程长任务 <b>${s.longTaskCount}</b> 次 / <b>${s.longTaskTotalMs}</b> ms</span>
    <span>掉帧 <b>${s.jankCount}</b> 次</span>
    <span>峰值缓存 <b>${cache.cachedTracks.length}</b> 段 / <b>${(cache.cachedBytes / 1024).toFixed(1)}</b> KiB</span>
  `;
}

els.btnClearLog.addEventListener('click', () => {
  clearEvents();
  els.timelineLog.innerHTML = '';
  mark('ui', '时间线已清空', {});
});
els.btnToggleLog.addEventListener('click', () => {
  const collapsed = els.timelineLog.classList.toggle('collapsed');
  els.btnToggleLog.textContent = collapsed ? '展开' : '折叠';
});

/* ---------------- 工具 ---------------- */
function fmtTime(sec) {
  if (!Number.isFinite(sec)) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/* ---------------- 启动 ---------------- */
renderTrackList();
renderSummary();

// 测试与调试钩子：真实浏览器/Playwright 通过 window.__AUDITION__ 读取内部状态
window.__AUDITION__ = {
  getEvents,
  summarize,
  // 测试锚点：打一个 ui 事件，时间戳与业务事件同一 performance.now() 时钟
  markTestPoint: (label) => mark('ui', label, {}),
  getState: () => ({
    ...state,
    player: {
      trackId: player.track?.id,
      currentTime: player.currentTime,
      duration: player.duration,
      isPlaying: player.isPlaying,
      audioSrc: player.audio.currentSrc,
      preload: player.audio.preload,
    },
    waveform: waveform.getCacheStats(),
  }),
  selectTrack,
  play: () => player.play(),
  pause: () => player.pause(),
  seek: (ratio) => player.seek(ratio),
  openEdit: () => els.btnEdit.click(),
  closeEdit: () => els.btnCloseEdit.click(),
};
