/**
 * 邮件内容的全局样式文本。
 *
 * 为什么是 TS 字符串而不是 .css 文件: 核对单导出需要把同一份 CSS 原样
 * 内联进下载的 HTML, 而 `.css?raw` 在测试环境会被样式插件替换成空串。
 * 用字符串常量可以保证屏幕渲染与导出文件用的是逐字相同的一份样式。
 *
 * 类名统一 .mail-*; 尺寸/行高与 src/engine/layoutConstants.ts 对应,
 * 估算与实测才能互相解释。
 */
export const MAIL_CSS = String.raw`/*
 * 邮件内容样式。
 *
 * 全部使用 .mail-* 类名且不依赖 scoped 属性:
 * 导出的核对单会把这段 CSS 原样内联进去, 让静态快照和屏幕上看到的一致。
 * 这里的尺寸/行高与 src/engine/layoutConstants.ts 一一对应, 估算和实测
 * 才能互相解释。
 */

.mail-canvas {
  box-sizing: border-box;
  position: relative;
  background: transparent;
}

.mail-body {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 18px;
  width: 100%;
  min-height: 100%;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB',
    'Microsoft YaHei', 'Noto Sans SC', 'Segoe UI', sans-serif;
  overflow: visible;
}

.mail-body *,
.mail-body *::before,
.mail-body *::after {
  box-sizing: border-box;
}

.mail-row {
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: nowrap;
}

.mail-block {
  position: relative;
  border-radius: 12px;
  padding: 14px;
  transition: outline-color 120ms ease, box-shadow 120ms ease;
  /* 角标会伸出边界一点, 不允许被裁掉。 */
  overflow: visible;
}

.mail-block[data-kind='header'],
.mail-block[data-kind='footer'] {
  padding: 16px;
}

.mail-block.is-selected {
  outline: 2px solid var(--proof-accent, #2f6fed);
  outline-offset: 2px;
}

.mail-block.is-selected::after {
  content: '';
  position: absolute;
  inset: -2px;
  border-radius: 14px;
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--proof-accent, #2f6fed) 18%, transparent);
  pointer-events: none;
}

.mail-eyebrow {
  font-size: 0.8em;
  line-height: 1.35;
  font-weight: 600;
  letter-spacing: 0.05em;
  opacity: 0.72;
  text-transform: none;
}

.mail-title {
  margin: 4px 0 6px;
  font-size: 1.18em;
  line-height: 1.3;
  font-weight: 650;
}

.mail-text {
  font-size: 1em;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: break-word;
}

.mail-image {
  display: block;
  width: 100%;
  margin-top: 10px;
  border-radius: 8px;
  object-fit: cover;
  background: rgba(0, 0, 0, 0.06);
}

.mail-alt {
  margin-top: 10px;
  padding: 8px;
  border: 1px dashed currentColor;
  border-radius: 8px;
  font-size: 0.95em;
  line-height: 1.45;
  white-space: normal;
  overflow-wrap: normal;
  word-break: normal;
  background: rgba(128, 128, 128, 0.1);
}

.mail-alt::before {
  content: '图片替代 · ';
  font-size: 0.78em;
  opacity: 0.7;
  white-space: nowrap;
}

.mail-hero-image {
  display: block;
  width: 100%;
  border-radius: 10px;
  object-fit: cover;
}

.mail-caption {
  margin-top: 10px;
  font-size: 0.85em;
  line-height: 1.35;
  opacity: 0.78;
}

.mail-header-sender {
  font-size: 1em;
  line-height: 1.35;
  font-weight: 650;
}

.mail-header-meta {
  margin-top: 4px;
  font-size: 0.85em;
  line-height: 1.35;
  opacity: 0.78;
}

.mail-footer {
  font-size: 0.8em;
  line-height: 1.4;
  opacity: 0.86;
}

.mail-footer-line + .mail-footer-line {
  margin-top: 4px;
}

.mail-button-wrap {
  display: block;
}

.mail-button {
  display: inline-block;
  max-width: 100%;
  padding: 10px 18px;
  border-radius: 999px;
  font-size: 1em;
  line-height: 1.35;
  font-weight: 650;
  text-decoration: none;
  text-align: center;
  white-space: normal;
  overflow-wrap: normal;
  word-break: normal;
}

.mail-badge {
  position: absolute;
  top: -10px;
  right: 10px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  line-height: 16px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: 0.02em;
  background: rgba(20, 24, 31, 0.78);
  color: #f4f6f9;
  pointer-events: none;
  white-space: nowrap;
}

.mail-badge.is-pushed {
  background: rgba(160, 82, 20, 0.9);
  top: 6px;
}

@media print {
  .mail-badge {
    display: none;
  }
}
`
