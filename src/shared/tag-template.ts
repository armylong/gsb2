/**
 * 电子价签卡片模板：漏洞模式与安全模式共用同一套 DOM 结构与样式，
 * 唯一区别是插值函数 esc —— 脆弱模式传「原样输出」，安全模式传 escapeHtml。
 * 这样对照演示中两侧界面完全一致，差异只在脚本是否执行。
 */
import type { TagView } from './types';

export function formatTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function tagCardInnerHtml(tag: TagView, esc: (value: unknown) => string): string {
  return `
    <div class="esl-card" data-tag-card-inner>
      <div class="esl-card__glow"></div>
      <div class="esl-card__head">
        <span class="esl-card__brand">鲜达农贸 · 电子价签</span>
        <span class="esl-card__id">${esc(tag.stallId)}</span>
      </div>
      <div class="esl-card__slogan" data-tag-slogan>${esc(tag.slogan)}</div>
      <div class="esl-card__product" data-tag-product>${esc(tag.product)}</div>
      <div class="esl-card__price-row">
        <span class="esl-card__currency">¥</span>
        <span class="esl-card__price" data-tag-price>${esc(tag.price.toFixed(2))}</span>
        <span class="esl-card__unit" data-tag-unit>${esc(tag.unit)}</span>
      </div>
      <div class="esl-card__origin">📍 产地 / 供货：<span data-tag-origin>${esc(tag.origin)}</span></div>
      <div class="esl-card__note-label">商户备注</div>
      <div class="esl-card__note" data-tag-note>${esc(tag.note)}</div>
      <div class="esl-card__foot">
        <span>同步时间 ${esc(formatTime(tag.updatedAt))}</span>
        <span class="esl-card__eink-dots">● ● ●</span>
      </div>
    </div>`;
}
