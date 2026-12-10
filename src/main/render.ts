/**
 * 主页面 DOM 渲染：所有动态文本经 textContent / 转义模板，
 * 价签卡片的 HTML 由当前 Policy 的 tagCardHtml 决定（安全模式全转义）。
 */
import type { Policy } from '../security/policy';
import { h } from '../shared/dom';
import type { DemoState } from './state';

export function renderStallList(state: DemoState, listEl: HTMLElement, countEl: HTMLElement): void {
  const stalls = state.filteredStalls();
  countEl.textContent = `${stalls.length} / ${state.stalls.length} 个摊位`;
  listEl.replaceChildren();
  if (stalls.length === 0) {
    listEl.append(h('li', { class: 'stall-empty' }, ['没有匹配的摊位，换个关键词试试（如「菜」「肉」「虾」）']));
    return;
  }
  for (const s of stalls) {
    const tag = state.tags[s.id];
    const btn = h('button', {
      type: 'button',
      class: `stall-item${state.selectedId === s.id ? ' is-selected' : ''}`,
      'data-stall-id': s.id,
    }, [
      h('div', { class: 'stall-item__top' }, [
        h('span', { class: 'stall-item__name' }, [s.name]),
        h('span', { class: 'stall-item__cat' }, [s.category]),
      ]),
      h('div', { class: 'stall-item__prod' }, [s.product]),
      h('div', { class: 'stall-item__top', style: 'margin-top:4px' }, [
        h('span', { class: 'stall-item__prod' }, [s.origin.split(' · ')[0]]),
        h('span', { class: 'stall-item__price' }, [`¥${tag.price.toFixed(2)}`]),
      ]),
    ]);
    btn.addEventListener('click', () => state.selectStall(s.id));
    listEl.append(h('li', {}, [btn]));
  }
}

export function renderCategoryChips(state: DemoState, chipsEl: HTMLElement): void {
  chipsEl.replaceChildren();
  for (const c of state.categories) {
    const chip = h('button', {
      type: 'button',
      class: `cat-chip${state.category === c ? ' is-active' : ''}`,
      'data-category': c,
    }, [c]);
    chip.addEventListener('click', () => state.setCategory(c));
    chipsEl.append(chip);
  }
}

export function renderTagStage(state: DemoState, policy: Policy, stageEl: HTMLElement, hintEl: HTMLElement): void {
  const tag = state.selectedTag;
  stageEl.innerHTML = policy.tagCardHtml(tag);
  hintEl.textContent = state.mode === 'secure'
    ? '· 输出已 HTML 转义，特殊符号无损'
    : '· ⚠️ 漏洞模式：模板原样插值';
}

export function renderRoleBadge(state: DemoState, badgeEl: HTMLElement, reasonEl: HTMLElement, adminBtn: HTMLButtonElement, adminHint: HTMLElement): void {
  const label = state.role === 'admin' ? '管理员' : state.role === 'viewer' ? '访客' : '店员';
  badgeEl.textContent = label;
  badgeEl.setAttribute('data-role', state.role);
  reasonEl.textContent = state.roleReason;
  if (state.role === 'admin') {
    adminBtn.disabled = false;
    adminBtn.textContent = '🔐 管理员批量改价控制台（已解锁 · 漏洞对照）';
    adminHint.textContent = '⚠️ 权限状态已被攻击链篡改（仅漏洞模式可复现）';
  } else {
    adminBtn.disabled = true;
    adminBtn.textContent = '🔐 管理员批量改价控制台（当前角色不可用）';
    adminHint.textContent = '权限状态零篡改是安全模式验收项之一';
  }
}

export function renderChildConn(state: DemoState, connEl: HTMLElement, textEl: HTMLElement): void {
  const anyConnected = state.childConnected || state.popupOpen;
  connEl.classList.toggle('is-on', state.childConnected);
  connEl.classList.toggle('is-bad', false);
  if (state.childConnected && state.popupOpen) textEl.textContent = 'iframe 与弹窗均已连接';
  else if (state.childConnected) textEl.textContent = '嵌套子窗体已连接';
  else if (state.popupOpen) textEl.textContent = '独立弹窗已打开（等待握手）';
  else textEl.textContent = '等待子窗体握手…';
  void anyConnected;
}

export function renderBanner(state: DemoState, slot: HTMLElement): void {
  slot.replaceChildren();
  if (!state.banner) return;
  const b = state.banner;
  slot.append(h('div', { class: 'exploit-banner', 'data-exploit-banner': b.id }, [
    h('div', { class: 'exploit-banner__icon', 'aria-hidden': 'true' }, ['🚨']),
    h('div', {}, [h('h3', {}, [b.title]), h('p', {}, [b.text])]),
  ]));
}

export function renderModeBanner(state: DemoState, el: HTMLElement): void {
  if (state.mode === 'secure') {
    el.className = 'mode-banner mode-banner--secure';
    el.innerHTML =
      '🛡️ <span><strong>安全加固模式（默认）</strong>：严格参数白名单 · 安全深合并（无 URL→配置合并）· 模板全量转义 · postMessage 来源精确校验与字段白名单。所有对抗输入将被拦截并记录。</span>';
  } else {
    el.className = 'mode-banner mode-banner--vuln';
    el.innerHTML =
      '⚠️ <span><strong>漏洞对照模式</strong>：保留地址参数脆弱解析、不安全深合并、裸模板 innerHTML、松散来源校验与全局 DOM 配置桥。可在右侧演练台/链路中真实复现利用链，仅供本地复盘。</span>';
  }
}
