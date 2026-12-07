/*
 * 经典脚本（非 ES module）：在所有模块脚本之前同步执行，
 * 抢先注册第一个 popstate 监听，把 pop 信息挂到 window.__POP_SPY__。
 * ES 模块的 import 是延迟执行的，无法靠模块加载顺序保证这一点。
 *
 * currentPosition 跟踪当前页 history 位置：
 *   - push/replace 经过包装的 history API 同步更新；
 *   - pop 在事件里按新 state.position 更新，并据此一次性算出 delta；
 *   - 被守卫拦下（留下）时这次 pop 不产生任何导航，浏览器 URL 也没变，
 *     簿记位置与浏览器保持一致，不会留下虚假历史。
 */
(function () {
  var lastPop = null;
  var currentPosition =
    (window.history.state && window.history.state.position) || 0;

  function readPosition(fallback) {
    return window.history.state && typeof window.history.state.position === 'number'
      ? window.history.state.position
      : fallback;
  }

  var origPush = window.history.pushState;
  window.history.pushState = function () {
    var ret = origPush.apply(this, arguments);
    currentPosition = readPosition(currentPosition + 1);
    return ret;
  };
  var origReplace = window.history.replaceState;
  window.history.replaceState = function () {
    var ret = origReplace.apply(this, arguments);
    currentPosition = readPosition(currentPosition);
    return ret;
  };

  window.addEventListener('popstate', function () {
    var newPosition = readPosition(currentPosition);
    lastPop = {
      kind: 'pop',
      position: newPosition,
      delta: newPosition - currentPosition,
      fullPath: window.location.pathname + window.location.search + window.location.hash
    };
    currentPosition = newPosition;
  });

  window.__POP_SPY__ = {
    take: function () {
      var info = lastPop;
      lastPop = null;
      return info;
    },
    stash: function (info) {
      lastPop = info;
    },
    position: function () {
      return currentPosition;
    }
  };
})();
