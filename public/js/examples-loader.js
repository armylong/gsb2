// 例图模块的动态加载器。
// 关键保证：
//  1) 窄屏加载进行中突然调宽 -> 复用同一个 in-flight Promise，不会二次 import/二次初始化
//  2) 失败后重试带唯一查询串，绕过模块映射里的失败记录
//  3) 模块未加载时，窄屏冷开不会产生任何 examples 相关脚本/数据/图片请求
let loadingPromise = null;
let attempt = 0;

// 测试钩子：页面 URL 带 ?delayJs=2200 时让动态 import 的模块在服务端慢响应，
// 用来验证"窄屏加载中途调宽"复用到同一个在途 Promise。
const delayParam = new URL(window.location.href).searchParams.get('delayJs');
const delaySuffix = delayParam ? `?delay=${delayParam}` : '';

export function loadExamplesModule() {
  if (loadingPromise) return loadingPromise; // 单例：任何布局下都只有一份在途加载
  const bust = attempt > 0 ? `?retry=${attempt}-${Date.now()}` : delaySuffix;
  loadingPromise = import(`./examples.js${bust}`)
    .catch((err) => {
      loadingPromise = null; // 允许重试
      throw err;
    });
  return loadingPromise;
}

export async function retryExamplesModule() {
  attempt += 1;
  loadingPromise = null;
  return loadExamplesModule();
}

export function isExamplesModuleLoaded() {
  return loadingPromise !== null;
}
