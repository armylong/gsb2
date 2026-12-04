import type { Breakpoints, TierName } from '../types'

/**
 * 卡片在三个档位的视觉差异（图片、长标题、附注不总在同一边）：
 * - compact: 纵向，图在上，标题/附注/按钮在下
 * - comfy : 图在左、文字在右；附注横排在标题下方
 * - wide  : 图在右、文字在左；附注变成挂在标题右侧的徽章
 *
 * 同一套卡片样式通过两种查询方式生效：
 * - mode=container: 外层包 @container（跟随容器宽度）
 * - mode=media    : 外层包 @media（跟随窗口宽度，对照组）
 */
export function buildCardCss(bp: Breakpoints, mode: 'container' | 'media'): string {
  const rule = (minPx: number, body: string) =>
    mode === 'container'
      ? `@container cardbox (min-width: ${minPx}px) {${body}}`
      : `@media (min-width: ${minPx}px) {${body}}`

  return `
.dc {
  --dc-gap: 10px;
  display: flex;
  flex-direction: column;
  gap: var(--dc-gap);
  padding: 14px;
  border: 1px solid var(--dc-border, #d7dce5);
  border-radius: 14px;
  background: var(--dc-surface, #fff);
  box-shadow: 0 1px 3px rgba(20, 28, 46, 0.08);
  text-align: left;
  font: inherit;
  color: inherit;
  width: 100%;
  box-sizing: border-box;
}
.dc.is-large {
  font-size: 17px;
  padding: 18px;
}
.dc__media {
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  min-height: 88px;
  border-radius: 10px;
  color: #fff;
  font-weight: 700;
  letter-spacing: 0.04em;
  background:
    repeating-linear-gradient(135deg, rgba(255,255,255,0.16) 0 10px, transparent 10px 20px),
    linear-gradient(135deg, var(--dc-tone, #6d7fff), var(--dc-tone-2, #41b6c4));
}
.dc.is-large .dc__media { min-height: 116px; font-size: 18px; }
.dc__body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}
.dc__title {
  margin: 0;
  font-size: 15px;
  line-height: 1.4;
  font-weight: 700;
  overflow-wrap: anywhere;
}
.dc.is-large .dc__title { font-size: 20px; }
.dc__note {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--dc-muted, #626b7d);
  overflow-wrap: anywhere;
}
.dc.is-large .dc__note { font-size: 15.5px; }
.dc__action {
  align-self: flex-start;
  margin-top: 2px;
  padding: 7px 14px;
  border: 0;
  border-radius: 999px;
  background: #2f6fed;
  color: #fff;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dc.is-large .dc__action { font-size: 16px; padding: 10px 18px; }
.dc__action:focus-visible,
.dc:focus-visible {
  outline: 3px solid #ff9f1c;
  outline-offset: 2px;
}
.dc--clipped {
  outline: 3px dashed #e03131;
  outline-offset: 2px;
}
.dc--located {
  animation: dc-flash 1.1s ease-in-out 2;
}
@keyframes dc-flash {
  0%, 100% { box-shadow: 0 1px 3px rgba(20,28,46,0.08); }
  50% { box-shadow: 0 0 0 6px rgba(255,159,28,0.55); }
}

${rule(
    bp.b1,
    `
.dc {
  flex-direction: row;
  align-items: stretch;
  gap: 14px;
}
.dc__media {
  width: 128px;
  min-height: 100%;
  order: -1; /* 图在左 */
}
.dc.is-large .dc__media { width: 158px; }
.dc__body { gap: 8px; }
.dc__note { order: 1; }
.dc__action { order: 2; }
`,
  )}

${rule(
    bp.b2,
    `
.dc {
  flex-direction: row;
  align-items: center;
  gap: 18px;
  padding: 18px 20px;
}
.dc__media {
  width: 148px;
  order: 2; /* 图换到右边 */
}
.dc.is-large .dc__media { width: 184px; }
.dc__body {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 12px;
}
.dc__title { flex: 0 1 auto; max-width: 100%; }
.dc__note {
  order: -1; /* 附注变成标题左侧的徽章 */
  flex: 0 0 auto;
  padding: 3px 10px;
  border-radius: 999px;
  background: #eef3ff;
  color: #2f5bd8;
  font-weight: 600;
  white-space: nowrap;
}
.dc__action { margin-left: auto; }
`,
  )}
`
}

export function tierForWidth(width: number, bp: Breakpoints): TierName {
  if (width >= bp.b2) return 'wide'
  if (width >= bp.b1) return 'comfy'
  return 'compact'
}

export const TIER_LABEL: Record<TierName, string> = {
  compact: '紧凑 · 竖排',
  comfy: '舒适 · 图在左',
  wide: '宽版 · 图在右',
}
