import { injectClassicScript } from './loader.js';
import { CORE_URL } from './core-config.js';

/**
 * 加载（并在需要时重复引用）检视核心 chunk。
 *
 * 这里故意每次调用都重新注入同一个经典脚本 URL：主检视入口与高级比对入口
 * 是两段独立代码，生产中也常见两个模块各自引用同一个公共 chunk。
 * 第一次注入产生真实网络请求；之后对同一 URL 的注入由浏览器缓存满足，
 * CDP 会记录 requestServedFromCache，面板据此把“实际请求”和“取缓存”列开。
 */
export function loadInspectCore(entryLabel) {
  WQ.chain.mark('app:load-core', { entry: entryLabel, file: CORE_URL.split('/').pop() });
  return injectClassicScript(CORE_URL, entryLabel).then(function () {
    if (!window.WQInspectCore) {
      throw new Error('inspect core global missing after load');
    }
    return window.WQInspectCore;
  });
}
