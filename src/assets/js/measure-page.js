/*
 * measure-page.js —— 「测量工具单独打开」独立页入口
 * 页面 URL：categories/<slug>/measure.html?spec=<specId>
 * 直接刷新/收藏该深链接时，本脚本负责按需加载测量模块。
 */

import { asset, escapeHtml } from './base.js';

const slot = document.getElementById('measure-slot');

function renderError(url, error) {
  slot.innerHTML = `
    <div class="feature-error" data-feature-error role="alert">
      <div class="err-title">⚠ 测量工具资源加载失败</div>
      <p>尝试请求：<code class="err-url" data-error-url="${escapeHtml(url)}">${escapeHtml(url)}</code></p>
      <p>报错：${escapeHtml(error?.message || String(error))}</p>
    </div>`;
  slot.dataset.error = 'true';
}

async function main() {
  const params = new URLSearchParams(location.search);
  const specId = params.get('spec') || document.body.dataset.spec || '';
  const categorySlug = params.get('c') || document.body.dataset.category || '';
  if (!specId) {
    renderError('(missing spec)', new Error('缺少 ?spec=<标本id> 参数'));
    return;
  }
  slot.innerHTML = '<div class="feature-loading"><div class="spinner"></div>正在加载测量工具脚本、样式与比例尺数据…</div>';
  const url = asset('assets/js/measure.js');
  try {
    const mod = await import(url);
    await mod.mountMeasure(slot, { specId, categorySlug });
  } catch (error) {
    console.error('[flora:measure-page] failed', url, error);
    renderError(url, error);
  }
}

main();
