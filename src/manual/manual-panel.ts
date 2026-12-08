import {
  MANUAL_SECTIONS,
  MANUAL_TOTAL_RULES,
  MANUAL_VERSION,
  type ManualRule,
} from './handbook-data';

export interface ManualDrawerHandle {
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
  destroy: () => void;
}

export interface MountManualOptions {
  onClose?: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const child of children) {
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function ruleMatches(rule: ManualRule, query: string): boolean {
  const haystack = [
    rule.id,
    rule.category,
    rule.fromCode,
    rule.fromName,
    rule.fromSymbol,
    rule.toCode,
    rule.toName,
    rule.toSymbol,
    rule.formula,
    rule.example,
    rule.description,
    rule.tip,
    rule.clause,
  ]
    .join(' ')
    .toLowerCase();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return terms.every((term) => haystack.includes(term));
}

/**
 * 把整本换算手册渲染到 host 中。组件本身只依赖 handbook-data，
 * 不依赖读数页状态 —— 因此手册打开/关闭不会触碰主读数 DOM。
 */
export function mountManualDrawer(host: HTMLElement, options: MountManualOptions = {}): ManualDrawerHandle {
  const openSections = new Set<string>([MANUAL_SECTIONS[0]?.key ?? '']);
  let query = '';
  let isOpen = false;

  const overlay = el('div', {
    class: 'manual-overlay',
    'data-testid': 'manual-overlay',
    'data-state': 'closed',
  });

  const closeButton = el(
    'button',
    { type: 'button', class: 'icon-btn manual-close', 'data-testid': 'manual-close', 'aria-label': '关闭换算手册' },
    '✕',
  );

  const searchInput = el('input', {
    type: 'search',
    class: 'manual-search-input',
    'data-testid': 'manual-search',
    placeholder: '搜索单位 / 规则，例如：摄氏度、mm、psi、加仑、HB-LENGTH',
    autocomplete: 'off',
    'aria-label': '搜索换算规则',
  }) as HTMLInputElement;

  const countLabel = el('span', { class: 'manual-count', 'data-testid': 'manual-count' });
  const body = el('div', { class: 'manual-body', 'data-testid': 'manual-body' });

  const drawer = el(
    'aside',
    {
      class: 'manual-drawer',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': '单位换算手册',
      'data-testid': 'manual-drawer',
      'data-state': 'closed',
    },
    el(
      'header',
      { class: 'manual-header' },
      el(
        'div',
        { class: 'manual-header-text' },
        el('h2', { class: 'manual-title' }, '单位换算手册'),
        el(
          'p',
          { class: 'manual-meta' },
          `内部规程 ${MANUAL_VERSION} · ${MANUAL_SECTIONS.length} 个量纲章节 · ${MANUAL_TOTAL_RULES} 条规则（演示假数据）`,
        ),
      ),
      closeButton,
    ),
    el(
      'div',
      { class: 'manual-toolbar' },
      searchInput,
      countLabel,
    ),
    body,
    el('div', { class: 'sr-only', 'data-testid': 'manual-rendered', 'aria-hidden': 'true' }, '手册规则已渲染'),
  );
  overlay.appendChild(drawer);
  host.appendChild(overlay);

  // ---- 渲染章节与规则卡片 ----
  const sectionRefs: {
    key: string;
    root: HTMLElement;
    sectionBody: HTMLElement;
    cardRefs: { card: HTMLElement; rule: ManualRule }[];
    toggle: HTMLButtonElement;
  }[] = [];

  for (const section of MANUAL_SECTIONS) {
    const cards: { card: HTMLElement; rule: ManualRule }[] = [];
    const ruleList = el('div', { class: 'rule-list' });

    for (const rule of section.rules) {
      const card = el(
        'article',
        { class: 'rule-card', 'data-testid': 'manual-rule', 'data-rule-id': rule.id },
        el(
          'div',
          { class: 'rule-pair' },
          el('span', { class: 'unit-badge unit-from' }, `${rule.fromSymbol} ${rule.fromName}`),
          el('span', { class: 'rule-arrow', 'aria-hidden': 'true' }, '→'),
          el('span', { class: 'unit-badge unit-to' }, `${rule.toSymbol} ${rule.toName}`),
          el('span', { class: 'rule-clause' }, rule.clause),
        ),
        el('code', { class: 'rule-formula' }, rule.formula),
        el('p', { class: 'rule-example' }, rule.example),
        el('p', { class: 'rule-desc' }, rule.description),
        el('p', { class: 'rule-tip' }, rule.tip),
        el('div', { class: 'rule-meta' }, `建议显示 ${rule.digits} 位有效口径 · 规则编号 ${rule.id}`),
      );
      cards.push({ card, rule });
      ruleList.appendChild(card);
    }

    const notesList = el(
      'ul',
      { class: 'manual-notes' },
      ...section.notes.map((note) => el('li', {}, note)),
    );

    const sectionBody = el(
      'div',
      { class: 'manual-section-body', 'data-testid': 'manual-section-body' },
      el('p', { class: 'manual-section-intro' }, section.intro),
      notesList,
      ruleList,
    );

    const toggle = el(
      'button',
      {
        type: 'button',
        class: 'manual-section-toggle',
        'data-testid': 'manual-section-toggle',
        'data-section-key': section.key,
        'aria-expanded': 'false',
      },
      el('span', { class: 'section-chevron', 'aria-hidden': 'true' }, '▸'),
      el('span', { class: 'section-title' }, section.title),
      el('span', { class: 'section-count' }, `${section.rules.length} 条`),
    ) as HTMLButtonElement;

    const sectionRoot = el(
      'section',
      { class: 'manual-section', 'data-testid': 'manual-section', 'data-section-key': section.key },
      toggle,
      sectionBody,
    );

    toggle.addEventListener('click', () => {
      if (openSections.has(section.key)) openSections.delete(section.key);
      else openSections.add(section.key);
      applySectionState();
    });

    body.appendChild(sectionRoot);
    sectionRefs.push({ key: section.key, root: sectionRoot, sectionBody, cardRefs: cards, toggle });
  }

  function applySectionState(): void {
    const searching = query.trim().length > 0;
    for (const ref of sectionRefs) {
      const expanded = searching || openSections.has(ref.key);
      ref.toggle.setAttribute('aria-expanded', String(expanded));
      ref.sectionBody.classList.toggle('is-open', expanded);
      ref.toggle.classList.toggle('is-open', expanded);
    }
  }

  function applyFilter(): void {
    query = searchInput.value;
    const q = query.trim();
    let visibleRules = 0;
    for (const ref of sectionRefs) {
      let sectionHits = 0;
      for (const { card, rule } of ref.cardRefs) {
        const hit = !q || ruleMatches(rule, q);
        card.hidden = !hit;
        if (hit) sectionHits += 1;
      }
      ref.root.hidden = q.length > 0 && sectionHits === 0;
      visibleRules += sectionHits;
    }
    countLabel.textContent = q
      ? `搜索“${q}”：命中 ${visibleRules} / ${MANUAL_TOTAL_RULES} 条`
      : `共 ${MANUAL_TOTAL_RULES} 条规则 · 点击章节标题展开`;
    applySectionState();
  }

  searchInput.addEventListener('input', applyFilter);
  applyFilter();

  // ---- 打开 / 关闭 / 焦点与滚动锁定 ----
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && isOpen) handleClose();
  };
  const onOverlayClick = (event: MouseEvent): void => {
    if (event.target === overlay) handleClose();
  };

  function handleClose(): void {
    if (!isOpen) return;
    isOpen = false;
    overlay.dataset.state = 'closed';
    drawer.dataset.state = 'closed';
    overlay.classList.remove('is-open');
    document.body.style.overflow = '';
    document.removeEventListener('keydown', onKeydown);
    options.onClose?.();
  }

  function open(): void {
    if (isOpen) return;
    isOpen = true;
    overlay.dataset.state = 'open';
    drawer.dataset.state = 'open';
    overlay.classList.add('is-open');
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeydown);
    // 打开后把焦点移到关闭按钮，搜索框保持可直接输入（不抢焦点，避免移动端弹键盘）
    closeButton.focus({ preventScroll: true });
  }

  overlay.addEventListener('click', onOverlayClick);
  closeButton.addEventListener('click', handleClose);

  return {
    open,
    close: handleClose,
    isOpen: () => isOpen,
    destroy: () => {
      document.removeEventListener('keydown', onKeydown);
      overlay.remove();
    },
  };
}
