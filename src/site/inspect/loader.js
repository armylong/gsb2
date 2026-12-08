/**
 * 经典脚本注入加载器。
 *
 * 生产包里动态带进来的「检视核心」是一个内容哈希命名的经典脚本 chunk。
 * 这里刻意不做 URL 去重：主检视流程和高级比对流程是两段独立代码，
 * 它们各自调用 injectClassicScript 引用同一个 chunk URL ——
 * 第一次是真实网络请求，第二次浏览器直接走缓存，面板需要把两次引用分开列。
 */

export function injectClassicScript(url, entryLabel) {
  WQ.chain.mark('script-inject:start', { url: url.split('/').pop(), entry: entryLabel });
  // 永不重置的引用入口台账：供面板「多入口回查」把每一次代码引用都列出来
  WQ.entryRefs = WQ.entryRefs || [];
  WQ.entryRefs.push({
    entry: entryLabel || 'unknown',
    file: url.split('/').pop(),
    t: Math.round(performance.now() * 100) / 100
  });

  return new Promise(function (resolve, reject) {
    var existed = document.querySelector('script[data-wq-chunk="' + url + '"]');
    var script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.dataset.wqChunk = url;
    script.dataset.wqEntry = entryLabel || 'unknown';

    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      WQ.chain.mark('script-inject:timeout', { url: url.split('/').pop() });
      reject(new Error('chunk load timeout: ' + url));
    }, 20000);

    script.onload = function () {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      WQ.chain.mark('script-inject:load', {
        url: url.split('/').pop(),
        entry: entryLabel,
        reusedElement: !!existed
      });
      resolve({ url: url, entry: entryLabel });
    };
    script.onerror = function () {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      WQ.chain.mark('script-inject:error', { url: url.split('/').pop(), entry: entryLabel });
      reject(new Error('chunk failed to load: ' + url));
    };

    // 真实生产形态：挂到 body（或 head）后由浏览器发起请求
    document.body.appendChild(script);
  });
}
