/*!
 * 水清工具站 · 公共脚本 wq-common
 * 同一份构建产物被「水质说明页」和「交互检视页」两个入口引用（内容哈希文件名）。
 * 提供：水质等级口径、链路打点、说明页图例渲染。
 */
(function () {
  'use strict';

  var WQ = (window.WQ = window.WQ || {});
  WQ.version = '1.0.0';

  // GB 5749-2022《生活饮用水卫生标准》浊度限值口径
  WQ.TURBIDITY_LIMIT_NTU = 1.0;

  WQ.gradeOfTurbidity = function (ntu) {
    if (typeof ntu !== 'number' || !isFinite(ntu)) {
      return { key: 'unknown', label: '暂无数据', tone: 'muted' };
    }
    if (ntu <= WQ.TURBIDITY_LIMIT_NTU) {
      return { key: 'excellent', label: '优 · 达标', tone: 'good' };
    }
    if (ntu <= 3) {
      return { key: 'fair', label: '轻度浑浊', tone: 'warning' };
    }
    return { key: 'poor', label: '超标 · 需处置', tone: 'critical' };
  };

  WQ.fmt = function (n, digits) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    return n.toFixed(digits == null ? 2 : digits);
  };

  /*
   * 链路打点：页面自身记录的阶段时间，用于和 CDP 采集到的浏览器真实请求互相印证。
   * 注意：依赖关系的权威来源是 Chrome CDP 的 initiator 触发链，这里只做旁证。
   */
  var chainRecords = [];
  WQ.chain = {
    mark: function (name, extra) {
      var rec = {
        name: name,
        t: Math.round(performance.now() * 100) / 100,
        at: new Date().toISOString(),
        extra: extra == null ? null : extra
      };
      chainRecords.push(rec);
      try { performance.mark('wq:' + name); } catch (e) { /* 旧浏览器忽略 */ }
      return rec;
    },
    log: function () { return chainRecords.slice(); },
    reset: function () { chainRecords.length = 0; }
  };

  WQ.clickT0 = function () {
    var t = performance.now();
    window.__WQ_CLICK_T0__ = t;
    return t;
  };

  /* 说明页图例自动渲染 */
  function renderLegends(root) {
    var scope = root || document;
    var nodes = scope.querySelectorAll ? scope.querySelectorAll('[data-wq-legend]') : [];
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute('data-wq-legend') !== 'turbidity') return;
      var rows = [
        { range: '0 – 1 NTU', label: '优，符合限值', tone: 'good' },
        { range: '1 – 3 NTU', label: '轻度浑浊，关注', tone: 'warning' },
        { range: '> 3 NTU', label: '超标，需处置', tone: 'critical' }
      ];
      el.innerHTML = rows.map(function (r) {
        return '<li><span class="dot dot-' + r.tone + '"></span>' +
          '<b>' + r.range + '</b><span>' + r.label + '</span></li>';
      }).join('');
    });
  }
  WQ.renderLegends = renderLegends;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { renderLegends(); });
  } else {
    renderLegends();
  }
})();
