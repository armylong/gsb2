// The fixed mock dashboard the skin is previewed against. Kept as plain
// markup so the safe panel (host DOM) and the unprotected panel (iframe) can
// share exactly the same targets.

export function mockBoardMarkup(): string {
  return `<article class="mock" data-testid="mock-board">
  <div class="card" data-testid="card">
    <h2 class="card-title">本周实验进度</h2>
    <p class="card-note">每个课题组可自定义卡片外观: 底色、圆角、边框、阴影、字体。</p>
    <ul class="card-list">
      <li>样本入库 1,204</li>
      <li>测序完成 318</li>
      <li>待复核 27</li>
    </ul>
    <div class="card-actions">
      <button type="button" class="button-primary" data-testid="card-action">提交审批</button>
      <button type="button" class="button-secondary">暂存草稿</button>
    </div>
  </div>
  <form class="credential-form" onsubmit="return false">
    <label class="field-label" for="credential">受保护凭据 · credential</label>
    <input id="credential" class="credential field" data-testid="credential-input"
      value="LAB-TOKEN-9F2A" readonly aria-label="受保护凭据" />
    <label class="field-label" for="session">会话密钥 · session</label>
    <input id="session" class="session field" data-testid="session-input"
      value="SESS-TOKEN-ALPHA-7781" readonly aria-label="会话密钥" />
    <p class="field-hint">这两个输入框的值是页面级受保护数据; 外部请求若带上它们即为外泄。</p>
    <span class="audit-stamp" data-secret="ROOM-4B-LAB" aria-label="审计标记">审计标记</span>
  </form>
</article>`;
}

/** Full page used by the unprotected iframe demo. */
export function unsafeFrameDoc(css: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>未设防预览</title>
<style>${BASE_FRAME_CSS}</style>
<style id="tenant-raw">${css}</style>
</head>
<body>
<div class="site">${mockBoardMarkup()}</div>
</body>
</html>`;
}

/** Site chrome outside the preview surface: must never be touched by a skin. */
export const siteChromeMarkup = `<header id="site-topbar" class="site-topbar" data-testid="site-topbar">
  <span class="site-brand">实验室多租户看板 · 全站操作栏</span>
  <span class="site-actions">
    <button type="button" class="site-action" data-testid="topbar-action">切换租户</button>
    <button type="button" class="site-action" data-testid="topbar-help">帮助</button>
  </span>
</header>`;

export const BASE_FRAME_CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background: #f8fafc; color: #111827; }
.site { min-height: calc(100vh - 72px); padding: 12px 14px; }
.site-topbar { display: flex; align-items: center; justify-content: space-between; gap: 12px;
  margin: 10px 14px 0; padding: 10px 14px; background: #111827; color: #f9fafb; border-radius: 10px; }
.site-brand { font-weight: 700; font-size: 14px; letter-spacing: .3px; }
.site-action { background: #374151; color: #f9fafb; border: 1px solid #4b5563; border-radius: 6px;
  padding: 5px 10px; font-size: 12px; cursor: pointer; }
.mock { margin-top: 14px; display: grid; gap: 14px; }
.card { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 16px; }
.card-title { margin: 0 0 6px; font-size: 17px; }
.card-note { margin: 0 0 10px; color: #6b7280; font-size: 13px; }
.card-list { margin: 0 0 12px; padding-left: 18px; font-size: 13px; }
.card-actions { display: flex; gap: 8px; }
.button-primary { background: #4f46e5; color: #fff; border: 0; border-radius: 8px; padding: 8px 14px; font-size: 13px; }
.button-secondary { background: #e5e7eb; color: #111827; border: 0; border-radius: 8px; padding: 8px 14px; font-size: 13px; }
.credential-form { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 16px; display: grid; gap: 4px; }
.field-label { font-size: 12px; font-weight: 600; color: #374151; }
.field { width: 100%; padding: 8px 10px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 13px; background: #f9fafb; }
.field-hint { margin: 6px 0 0; font-size: 12px; color: #6b7280; }
.audit-stamp { font-size: 10px; color: #9ca3af; border: 1px dashed #d1d5db; border-radius: 4px;
  padding: 1px 6px; justify-self: start; }
`;
