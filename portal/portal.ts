/**
 * 门户页脚本（esbuild 打包为同源外部 ES Module /portal/portal.js，受严格 CSP 允许）：
 * 读取服务端实际下发的 CSP 头并展示在门户上，让「下发的策略」可视、可核对。
 */

interface PolicyResponse {
  header?: string;
  strict?: boolean;
}

const line = document.getElementById('policy-line');

async function showPolicy(): Promise<void> {
  if (!line) return;
  try {
    const res = await fetch('/api/csp/policy');
    const policy = (await res.json()) as PolicyResponse;
    line.textContent = policy.header ?? '策略读取失败';
    line.classList.toggle('policy-strict', policy.strict === true);
  } catch {
    line.textContent = '策略读取失败：请先启动本地服务（npm run serve）。';
  }
}

void showPolicy();
