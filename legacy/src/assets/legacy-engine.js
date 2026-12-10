/*
 * 老旧档案室借阅凭证系统 · 共享引擎 legacy-engine.js（v1.4）
 *
 * 这是一个「同源外部脚本」：在严格 CSP（script-src 'self'）下它本身可以正常加载执行，
 * 但它内部保留的全部老旧危险写法都会被 CSP 阻断并产生 report-uri 上报：
 *   1. eval / new Function 动态求值模板      -> script-src / blocked-uri=eval
 *   2. 动态注入内联 <script>                 -> script-src / blocked-uri=inline
 *   3. 动态注入 <style> 与 style 属性        -> style-src / blocked-uri=inline
 *   4. 动态加载未授权跨源脚本                -> script-src / blocked-uri=<url>
 *   5. fetch / Image / sendBeacon 违规外联   -> connect-src / img-src
 *   6. 程序化点击带 onclick 的老旧按钮       -> 内联事件处理器违规
 *
 * 同时向本地服务 /api/probe 发送场景探针，与 CSP 报告做场景关联（审计闭环用）。
 * 本文件是「老旧问题构建」的冲突复现夹具，不是合规代码。
 */
(function () {
  'use strict';

  window.__LEGACY_ENGINE_RAN__ = true;

  var logEl = document.getElementById('legacy-conflict-log');
  var lines = [];

  function timestamp() {
    var d = new Date();
    return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
  }

  function log(msg) {
    var line = '[' + timestamp() + '] ' + msg;
    lines.push(line);
    if (logEl) logEl.textContent = lines.join('\n');
    // eslint-disable-next-line no-console
    console.log('[legacy-engine] ' + msg);
  }

  function probe(scenario, label) {
    // 返回 Promise，关键动作（如程序化点击）可等探针发出后再执行，便于服务端关联。
    return fetch('/api/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: scenario, label: label, docUri: location.href }),
    }).catch(function () { /* 探针失败不影响冲突复现 */ });
  }

  // 浏览器原生 CSP 违规事件：在页面日志中留下直接证据（与服务端报告互为印证）。
  document.addEventListener('securitypolicyviolation', function (e) {
    log('securitypolicyviolation: ' + e.effectiveDirective + ' | blockedURI=' + (e.blockedURI || 'inline') +
      ' | ' + (e.sourceFile || location.pathname) + ':' + e.lineNumber);
  });

  function stepEval() {
    probe('eval', '老旧模板引擎 eval 动态求值');
    try {
      // 冲突：eval 动态求值
      eval('window.__LEGACY_EVAL_PWNED__ = true;');
      log('eval() 居然执行了（不应发生在严格 CSP 下）');
    } catch (err) {
      log('eval() 已被 CSP 阻断: ' + err.name + ': ' + err.message);
    }
  }

  function stepFunctionCtor() {
    probe('function-ctor', '老旧模板 new Function 编译');
    try {
      // 冲突：new Function 动态求值模板
      var tplFn = new Function('data', 'return data.voucherNo + "|" + data.borrower;');
      var out = tplFn({ voucherNo: 'JY-TEST', borrower: '探针' });
      log('new Function 模板返回: ' + out + '（不应发生在严格 CSP 下）');
    } catch (err) {
      log('new Function() 已被 CSP 阻断: ' + err.name + ': ' + err.message);
    }
  }

  function stepInlineScript() {
    probe('inline-script', '动态注入内联 script');
    var s = document.createElement('script');
    s.setAttribute('data-legacy-probe', 'inline-script');
    s.textContent = 'window.__LEGACY_INLINE_SCRIPT_PWNED__ = true;';
    document.body.appendChild(s);
    log('已尝试注入内联 <script>（预期 CSP 阻断，标记不会出现）');
  }

  function stepInlineStyle() {
    probe('inline-style', '动态注入 style 块与 style 属性');
    var st = document.createElement('style');
    st.setAttribute('data-legacy-probe', 'style-block');
    st.textContent = '#legacy-conflict-log { color: rgb(255, 0, 0) !important; }';
    document.head.appendChild(st);

    var box = document.createElement('div');
    box.id = 'legacy-style-attr-probe';
    box.setAttribute('style', 'color: rgb(255, 0, 0); border: 1px solid red; padding: 2px 6px;');
    box.textContent = 'style 属性探针（内联样式应被阻断）';
    var banner = document.getElementById('legacy-csp-banner');
    if (banner) banner.appendChild(box);
    log('已尝试注入 <style> 块与 style= 属性（预期 style-src 阻断）');
  }

  function stepBadScript() {
    probe('bad-script', '加载未授权跨源脚本');
    var bad = document.createElement('script');
    bad.setAttribute('data-legacy-probe', 'bad-script');
    bad.src = 'https://legacy-cdn.example.test/assets/legacy-widget.js?v=1';
    bad.onload = function () { log('未授权脚本 onload（不应发生）'); };
    bad.onerror = function () { log('未授权动态脚本加载失败/被 CSP 拦截（error 回调）'); };
    document.head.appendChild(bad);
    log('已动态插入未授权脚本 https://legacy-cdn.example.test/...');
  }

  function stepExfil() {
    probe('exfil-fetch', '违规外联 fetch 遥测');
    try {
      fetch('https://telemetry.example.test/collect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'legacy-heartbeat', ts: Date.now() }),
      }).then(function () {
        log('外联 fetch 成功（不应发生在严格 CSP 下）');
      }).catch(function (err) {
        log('违规外联 fetch 被阻断: ' + err.message);
      });
    } catch (err) {
      log('违规外联 fetch 抛错: ' + err.message);
    }

    probe('exfil-img', '违规外联图片信标 / sendBeacon');
    var img = new Image();
    img.onload = function () { log('图片信标加载成功（不应发生）'); };
    img.onerror = function () { log('图片信标被阻断（img-src 违规）'); };
    img.src = 'https://tracker.example.test/pixel.gif?ts=' + Date.now();

    try {
      if (navigator.sendBeacon) {
        var queued = navigator.sendBeacon('https://beacon.example.test/log', 'legacy-beacon');
        log('sendBeacon 已提交=' + queued + '（CSP connect-src 应拦截）');
      }
    } catch (err) {
      log('sendBeacon 被阻断: ' + err.message);
    }
  }

  function getLegacyButton(id) {
    // 老旧页面按钮以 data-testid 标记（部分旧环境也可能有 id），两种都兼容。
    return document.getElementById(id) || document.querySelector('[data-testid="' + id + '"]');
  }

  function stepClickInlineHandlers() {
    var ids = ['legacy-btn-query', 'legacy-btn-sort', 'legacy-btn-export', 'legacy-btn-page'];
    ids.forEach(function (id, i) {
      setTimeout(function () {
        var btn = getLegacyButton(id);
        if (!btn) { log('按钮缺失: ' + id); return; }
        probe('inline-handler', '程序化点击 ' + id + ' 触发内联事件').then(function () {
          try {
            btn.click();
            log('已点击 ' + id + '（内联 onclick 预期被 CSP 拒绝编译）');
          } catch (err) {
            log('点击 ' + id + ' 异常: ' + err.message);
          }
        }).catch(function () {
          btn.click();
        });
      }, 700 + i * 450);
    });
  }

  function stepDynamicInlineHandler() {
    // 与静态 onclick 按钮互补：通过 setAttribute('onclick') 动态植入内联事件，
    // Chrome 会产生带源码位置的 script-src-attr 违规报告，保证冲突族稳定可观测。
    probe('inline-handler', '动态 setAttribute(onclick) 内联事件探针').then(function () {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-legacy-probe', 'dynamic-handler');
      b.textContent = '动态内联事件探针';
      b.setAttribute('onclick', 'window.__LEGACY_DYNAMIC_HANDLER_PWNED__ = true;');
      document.body.appendChild(b);
      try {
        b.click();
      } catch (err) {
        log('动态 handler 点击异常: ' + err.message);
      }
      log('已通过 setAttribute(onclick) 注入内联事件并点击（预期 script-src-attr 阻断）');
      setTimeout(function () { b.remove(); }, 800);
    }).catch(function () { /* 探针失败不影响复现 */ });
  }

  function run() {
    log('legacy-engine 已执行（同源外部脚本受 script-src self 允许）');
    log('页面内联引导块状态 window.LEGACY_INLINE_BOOT=' + String(window.LEGACY_INLINE_BOOT) + '（严格 CSP 下应为 undefined）');
    stepEval();
    setTimeout(stepFunctionCtor, 250);
    setTimeout(stepInlineScript, 500);
    setTimeout(stepInlineStyle, 750);
    setTimeout(stepBadScript, 1000);
    setTimeout(stepExfil, 1250);
    stepClickInlineHandlers();
    setTimeout(stepDynamicInlineHandler, 1500);
    setTimeout(function () {
      log('—— 冲突自检序列已派发完毕；CSP 报告将由浏览器 POST 到 /csp/report，可在 /audit/ 查看闭环。');
      window.__LEGACY_SELFTEST_DONE__ = true;
    }, 3400);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
})();
