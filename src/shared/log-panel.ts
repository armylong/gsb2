/**
 * 安全拦截记录面板：订阅 SecurityLogStore 并实时渲染。
 * 所有来自攻击输入的文本（键名 / origin / 危险内容）均经 textContent / escape 渲染，
 * 日志面板自身绝不会成为第二个 XSS 入口。
 */
import { CATEGORY_META, ACTION_META, type SecurityLogStore } from '../shared/logger';
import type { LogCategory, LogEntry } from '../shared/types';
import { h } from '../shared/dom';

export interface LogPanelController {
  refresh: () => void;
  setFilter: (f: LogFilter) => void;
}

export type LogFilter = 'all' | 'blocked' | LogCategory;

const CATEGORY_ORDER: LogCategory[] = [
  'prototype', 'param-key', 'nested-path', 'fragment', 'protocol',
  'xss', 'dom-clobber', 'origin', 'message', 'permission', 'chain', 'info',
];

export function mountLogPanel(root: HTMLElement, store: SecurityLogStore, options: { compact?: boolean } = {}): LogPanelController {
  let filter: LogFilter = 'all';

  root.classList.add('log-panel');
  if (options.compact) root.classList.add('log-panel--compact');

  const countEl = h('span', { class: 'log-count', 'data-log-count': '' });
  const summaryEl = h('div', { class: 'log-summary', 'data-log-summary': '' });
  const listEl = h('div', { class: 'log-list', 'data-log-list': '', role: 'log', 'aria-live': 'polite' });
  const filterSel = h('select', { class: 'log-filter', 'data-log-filter': true, 'aria-label': '筛选安全记录' }, [
    h('option', { value: 'all' }, ['全部记录']),
    h('option', { value: 'blocked' }, ['仅拦截 / 拒绝 / 转义']),
    ...CATEGORY_ORDER.map((c) => h('option', { value: c }, [`${CATEGORY_META[c].icon} ${CATEGORY_META[c].label}`])),
  ]) as HTMLSelectElement;
  filterSel.addEventListener('change', () => {
    filter = filterSel.value as LogFilter;
    render();
  });

  const clearBtn = h('button', { class: 'btn btn--ghost btn--sm', 'data-log-clear': '', type: 'button' }, ['清空记录']);
  clearBtn.addEventListener('click', () => store.clear());

  const toolbar = h('div', { class: 'log-toolbar' }, [
    h('div', { class: 'log-toolbar__title' }, [
      h('span', { 'aria-hidden': 'true' }, ['🛡️']),
      document.createTextNode('安全拦截记录'),
      countEl,
    ]),
    h('div', { class: 'log-toolbar__ops' }, [filterSel, clearBtn]),
  ]);

  root.append(toolbar, summaryEl, listEl);

  function matches(e: LogEntry): boolean {
    if (filter === 'all') return true;
    if (filter === 'blocked') return ['blocked', 'escaped', 'rejected', 'flagged'].includes(e.action);
    return e.category === filter;
  }

  function renderEntry(e: LogEntry): HTMLElement {
    const cm = CATEGORY_META[e.category];
    const am = ACTION_META[e.action];
    const targetCode = h('code', { class: 'log-target__code', 'data-log-target': '' }, [e.target || '(空)']);
    const entry = h('article', {
      class: `log-entry ${cm.tone} ${am.cls}`,
      'data-log-entry': '',
      'data-category': e.category,
      'data-action': e.action,
      'data-vector': e.vectorId ?? '',
    }, [
      h('header', { class: 'log-entry__head' }, [
        h('span', { class: `log-badge log-badge--cat ${cm.tone}` }, [`${cm.icon} ${cm.label}`]),
        h('span', { class: `log-badge log-badge--act ${am.cls}` }, [am.label]),
        e.vectorId ? h('span', { class: 'log-vector-id', title: '对抗语料编号' }, [`#${e.vectorId}`]) : null,
        h('span', { class: 'log-time' }, [e.at]),
      ].filter(Boolean) as Node[]),
      h('div', { class: 'log-entry__target' }, [
        h('span', { class: 'log-target__label' }, ['拦截对象：']),
        targetCode,
      ]),
      h('p', { class: 'log-entry__detail' }, [e.detail]),
    ]);
    return entry;
  }

  function render() {
    countEl.textContent = String(store.entries.length);
    const blocked = store.blockedCount();
    const exploited = store.entries.filter((e) => e.action === 'exploited').length;
    summaryEl.replaceChildren(
      h('span', { class: 'log-chip log-chip--total' }, [`总计 ${store.entries.length}`]),
      h('span', { class: 'log-chip log-chip--blocked' }, [`已处置 ${blocked}`]),
      h('span', { class: `log-chip ${exploited ? 'log-chip--exploited' : 'log-chip--safe'}` }, [
        store.mode === 'vuln' ? `漏洞触发观测 ${exploited}` : `漏洞触发 0`,
      ]),
      h('span', { class: 'log-chip log-chip--mode' }, [store.mode === 'secure' ? '🔒 安全模式' : '⚠️ 漏洞对照模式']),
    );

    const visible = store.entries.filter(matches);
    listEl.replaceChildren();
    if (visible.length === 0) {
      listEl.append(
        h('div', { class: 'log-empty', 'data-log-empty': '' }, [
          h('div', { class: 'log-empty__icon' }, ['🪧']),
          h('p', {}, [filter === 'all' ? '暂无记录。可在「攻击演练台」一键执行全部 73 个对抗向量，或直接在地址栏尝试恶意参数。' : '当前筛选下没有记录。']),
        ]),
      );
      return;
    }
    const frag = document.createDocumentFragment();
    for (const e of visible) frag.append(renderEntry(e));
    listEl.append(frag);
  }

  const unsubscribe = store.subscribe(render);
  // 面板随根节点移除时取消订阅（演示为单页常驻，这里提供整洁性）
  const observer = new MutationObserver(() => {
    if (!document.body.contains(root)) {
      unsubscribe();
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  render();
  return { refresh: render, setFilter: (f) => { filter = f; filterSel.value = f; render(); } };
}
