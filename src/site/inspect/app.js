/**
 * 交互检视页主入口（构建产物 assets/inspect-app-[hash].js）。
 * 负责采样点选择、两个触发入口的按钮接线、骨架与按钮状态、链路日志展示。
 * 真正的延迟 chunk 加载在 core-client / loader 中完成。
 */
import { loadInspectCore } from './core-client.js';
import { VARIANT } from './core-config.js';

(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var state = {
    sampleId: params.get('sample') || 'qinghe-01',
    indicator: params.get('indicator') || 'turbidity',
    busy: false,
    compareBusy: false
  };

  var sampleList = document.getElementById('sample-list');
  var btnAnalyze = document.getElementById('btn-analyze');
  var btnCompare = document.getElementById('btn-compare');
  var resultPanel = document.getElementById('result-panel');
  var compareCard = document.getElementById('compare-card');
  var comparePanel = document.getElementById('compare-panel');
  var hint = document.getElementById('action-hint');
  var t0Note = document.getElementById('click-t0-note');
  var chainLog = document.getElementById('chain-log');

  document.getElementById('variant-label').textContent =
    VARIANT === 'improved' ? '改进产物（预加载 + 并行）' : '串联等待构建（legacy）';
  document.getElementById('variant-footer').textContent = VARIANT;

  function syncChips() {
    var chips = sampleList.querySelectorAll('.wq-sample-chip');
    Array.prototype.forEach.call(chips, function (chip) {
      chip.setAttribute('aria-pressed', chip.dataset.sample === state.sampleId ? 'true' : 'false');
    });
  }

  function setButtonBusy(btn, busy, busyText) {
    var label = btn.querySelector('.btn-label');
    // 只在首次进入忙碌时记住原始文案；同一轮里的阶段切换（加载核心→拉数据）不能覆盖它
    if (busy && !btn.dataset.originalLabel) {
      btn.dataset.originalLabel = label.textContent;
    }
    if (busy) {
      label.textContent = busyText || '处理中…';
      if (!btn.querySelector('.spinner')) {
        var sp = document.createElement('span');
        sp.className = 'spinner';
        sp.setAttribute('aria-hidden', 'true');
        btn.insertBefore(sp, label);
      }
      btn.disabled = true;
    } else {
      label.textContent = btn.dataset.originalLabel || label.textContent;
      delete btn.dataset.originalLabel;
      var sp = btn.querySelector('.spinner');
      if (sp) sp.remove();
      btn.disabled = false;
    }
  }

  function showSkeleton(panel, text) {
    panel.dataset.ready = '0';
    panel.dataset.error = '0';
    panel.innerHTML =
      '<div class="wq-skeleton">' +
        '<div class="wq-sk-bar w70"></div>' +
        '<div class="wq-sk-bar w90"></div>' +
        '<div class="wq-sk-bar w45"></div>' +
      '</div>' +
      '<p class="wq-note">' + (text || '资源加载中…') + '</p>';
  }

  function renderChainLog() {
    var log = WQ.chain.log();
    if (!log.length) return;
    chainLog.textContent = log.map(function (r) {
      var extra = r.extra ? ' ' + JSON.stringify(r.extra) : '';
      return '+' + String(r.t).padStart(8, ' ') + 'ms  ' + r.name + extra;
    }).join('\n');
  }
  setInterval(renderChainLog, 400);
  document.addEventListener('wq:first-result', function (e) {
    renderChainLog();
    // 首个可见结果在双 rAF 后才打点，这里用事件携带的 TTVR 回填提示
    var ttvr = e && e.detail && e.detail.ttvrMs != null ? e.detail.ttvrMs : window.__WQ_TTVR__;
    if (ttvr != null && /检视完成/.test(hint.textContent)) {
      hint.textContent = '检视完成：首个可见结果耗时 ' + Math.round(ttvr) + ' ms（页面时钟）';
    }
  });
  document.addEventListener('wq:result-error', renderChainLog);
  document.addEventListener('wq:compare-result', renderChainLog);

  sampleList.addEventListener('click', function (e) {
    var chip = e.target.closest ? e.target.closest('.wq-sample-chip') : null;
    if (!chip) return;
    state.sampleId = chip.dataset.sample;
    syncChips();
    hint.textContent = '已选择「' + chip.querySelector('.name').childNodes[0].textContent.trim() + '」，点击开始检视';
    WQ.chain.mark('ui:sample-select', { sample: state.sampleId });
  });

  btnAnalyze.addEventListener('click', function () {
    if (state.busy) return;
    state.busy = true;
    WQ.clickT0();
    t0Note.style.display = 'block';
    t0Note.textContent = '点击起点 t0 = performance.now() ' + Math.round(window.__WQ_CLICK_T0__) + ' ms';
    setButtonBusy(btnAnalyze, true, '正在加载检视核心…');
    hint.textContent = '已点击：等待动态脚本 → 样式 → 数据（见请求面板瀑布图）';
    showSkeleton(resultPanel, '正在从另一段代码带入检视核心脚本（文件名是内容哈希）…');
    WQ.chain.reset();
    renderChainLog();
    WQ.chain.mark('ui:analyze-click', { sample: state.sampleId, variant: VARIANT });

    loadInspectCore('analyze-primary')
      .then(function (core) {
        setButtonBusy(btnAnalyze, true, '正在拉取样式与分析数据…');
        return core.runAnalysis({ sampleId: state.sampleId, indicator: state.indicator });
      })
      .then(function () {
        state.busy = false;
        setButtonBusy(btnAnalyze, false);
        hint.textContent = '检视完成：首个可见结果耗时 ' + (window.__WQ_TTVR__ || '—') + ' ms（页面时钟）';
      })
      .catch(function (err) {
        state.busy = false;
        setButtonBusy(btnAnalyze, false);
        hint.textContent = '检视失败：' + (err.message || err) + ' —— 面板中失败请求标红';
        resultPanel.dataset.ready = '0';
        resultPanel.dataset.error = '1';
        resultPanel.innerHTML =
          '<div class="wq-error-card" role="alert">' +
            '<h4>检视核心加载或执行失败</h4>' +
            '<p>动态脚本链路未能完成，资源请求详情面板中对应的请求会显示失败或 404。</p>' +
            '<p style="margin-top:6px;font-family:var(--mono);font-size:12.5px">' +
              String(err && err.message ? err.message : err) + '</p>' +
          '</div>';
      });
  });

  btnCompare.addEventListener('click', function () {
    if (state.compareBusy) return;
    state.compareBusy = true;
    setButtonBusy(btnCompare, true, '正在打开比对…');
    compareCard.hidden = false;
    showSkeleton(comparePanel, '高级比对同样引用检视核心脚本（第二次引用应命中缓存）…');
    WQ.chain.mark('ui:compare-click', { variant: VARIANT });

    loadInspectCore('compare-secondary')
      .then(function (core) {
        setButtonBusy(btnCompare, true, '正在拉取比对数据…');
        return core.runCompare({ a: 'qinghe-01', b: 'reservoir-02' });
      })
      .then(function () {
        state.compareBusy = false;
        setButtonBusy(btnCompare, false);
        hint.textContent = '比对完成：第二个入口对同一核心脚本的引用走缓存';
      })
      .catch(function (err) {
        state.compareBusy = false;
        setButtonBusy(btnCompare, false);
        hint.textContent = '比对失败：' + (err.message || err);
        comparePanel.dataset.ready = '0';
        comparePanel.innerHTML =
          '<div class="wq-error-card" role="alert"><h4>比对链路失败</h4><p>' +
          String(err && err.message ? err.message : err) + '</p></div>';
      });
  });

  syncChips();
  WQ.chain.mark('app:ready', { variant: VARIANT, sample: state.sampleId });
  renderChainLog();
})();
