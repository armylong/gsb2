import '../shared/site.css';
import { el, mount, pageHeader, footerNote, fmtInt } from '../shared/util.js';
import { statusRows, dateLabel, daysUntil } from '../shared/format.js';
import { sectionNote, bridgeList, crews } from '../assets/materials/home-view/list.js';
import { teaser, teaserCount } from '../assets/materials/home-view/teaser.js';
import { heroFacts, heroSummary } from '../shared/hero.js';
import { bridgeSvg } from '../shared/bridge-svg.js';
import { foundationNotes } from '../assets/materials/standard-docs/foundation-notes.js';
import { erosionNotes, erosionSummary } from '../assets/materials/notes/erosion.js';
import { settlementPoints, settlementNote } from '../assets/materials/notes/settlement.js';

const rows = statusRows(bridgeList);
const summary = heroSummary(rows);

function statCards() {
  return el('div', { class: 'grid-2' },
    ...heroFacts.map((fact) => el('div', { class: 'card' },
      el('div', { class: 'metric-label', text: fact.label }),
      el('div', { class: 'metric', text: fact.value }),
      el('div', { class: 'muted', text: fact.note }),
    )),
  );
}

function overviewTable() {
  const head = ['编号', '桥梁', '结构类型', '评定', '跨径', '日流量/容量', '下次定检', '班组'];
  return el('table', {},
    el('thead', {}, el('tr', {}, ...head.map((h, i) => el('th', { class: i >= 4 ? 'num' : '', text: h })))),
    el('tbody', {}, ...rows.map((r) => el('tr', {},
      el('td', { class: 'mono', text: r.id }),
      el('td', { text: r.name }),
      el('td', { text: r.type }),
      el('td', {}, el('span', { class: `badge ${r.tone}`, text: r.condition })),
      el('td', { class: 'num', text: r.span }),
      el('td', { class: 'num', text: r.load }),
      el('td', {}, el('span', { text: r.next }), el('span', { class: 'muted', text: ` · ${r.days < 0 ? '已逾期' : `${r.days} 天`}` })),
      el('td', { text: r.crew }),
    ))),
  );
}

function notesPanel() {
  return el('div', { class: 'grid-2' },
    el('section', { class: 'card' },
      el('h2', { text: '常规定检要点' }),
      el('p', { class: 'hint', text: `${sectionNote} 共 ${foundationNotes.length} 条。` }),
      el('ol', { class: 'mono' }, ...foundationNotes.map((n) => el('li', { text: `${n.code} · ${n.text}` }))),
    ),
    el('section', { class: 'card' },
      el('h2', { text: '基础冲刷观察' }),
      el('p', { class: 'hint', text: erosionSummary }),
      el('table', {},
        el('thead', {}, el('tr', {}, el('th', { text: '桥梁' }), el('th', { text: '部位' }), el('th', { text: '等级' }), el('th', { text: '记录' }))),
        el('tbody', {}, ...erosionNotes.map((n) => el('tr', {},
          el('td', { class: 'mono', text: n.station }),
          el('td', { text: n.part }),
          el('td', {}, el('span', { class: `badge ${n.grade === '重度' ? 'danger' : n.grade === '中度' ? 'warn' : 'muted'}`, text: n.grade })),
          el('td', { text: n.note }),
        ))),
      ),
    ),
  );
}

function teaserPanel() {
  return el('section', { class: 'card' },
    el('h2', { text: teaser.title }),
    el('p', { class: 'hint', text: teaser.intro }),
    el('ul', {}, ...teaser.items.map((it) => el('li', {},
      el('span', { class: 'mono', text: it.code }), ' ', el('strong', { text: it.name }),
      el('span', { class: 'muted', text: ` — ${it.reason}` }),
    ))),
    el('div', { class: 'row-actions' },
      el('a', { class: 'button secondary', href: './guides.html', text: '前往巡检图解查看点位' }),
      el('span', { class: 'muted', text: `共 ${teaserCount()} 个点位，图解页按里程排列。` }),
    ),
  );
}

function structurePanel() {
  return el('section', { class: 'card' },
    el('h2', { text: '梁体与支座示意' }),
    el('p', { class: 'hint', text: '右侧点开结构图后会加载支座细部图与完整点位图集。' }),
    el('div', { class: 'grid-2' },
      el('div', { html: bridgeSvg() }),
      el('div', {},
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', { text: '编号' }), el('th', { text: '沉降（本年度累计）' }), el('th', { text: '备注' }))),
          el('tbody', {}, ...settlementPoints.map((p) => el('tr', {},
            el('td', { class: 'mono', text: p.id }),
            el('td', { class: 'num', text: `${p.delta} ${p.unit}` }),
            el('td', { text: p.place }),
          ))),
        ),
        el('p', { class: 'hint', text: settlementNote }),
      ),
    ),
    el('div', { class: 'row-actions' },
      el('button', { class: 'button secondary', type: 'button', 'data-open-detail': 'structure', text: '打开支座细部图' }),
    ),
    el('div', { class: 'panel-slot', 'data-slot': 'structure' }),
  );
}

function render() {
  const page = el('main', { class: 'page' },
    pageHeader('home', '河谷桥梁养护总览', `在册 ${summary.total} 座桥梁，${summary.needAttention} 座列入复检或封闭，${summary.heavyLoad} 座日流量超过容量七成。`),
    el('div', { class: 'layout' },
      statCards(),
      el('section', { class: 'card' }, el('h2', { text: '桥梁清单' }), el('p', { class: 'hint', text: sectionNote }), overviewTable()),
      notesPanel(),
      teaserPanel(),
      structurePanel(),
      el('section', { class: 'card' },
        el('h2', { text: '班组与装备' }),
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', { text: '班组' }), el('th', { text: '负责人' }), el('th', { text: '职责' }), el('th', { text: '主要装备' }))),
          el('tbody', {}, ...crews.map((c) => el('tr', {},
            el('td', { text: c.id }), el('td', { text: c.lead }), el('td', { text: c.scope }), el('td', { text: c.equipment }),
          ))),
        ),
        el('p', { class: 'hint', text: `数据总量 ${fmtInt(bridgeList.length)} 座桥梁；下次定检最近一项为 ${dateLabel([...bridgeList].sort((a, b) => a.next.localeCompare(b.next))[0].next)}。` }),
      ),
    ),
    footerNote('home'),
  );
  mount('#app', page);
  document.querySelector('#page-state').dataset.state = 'ready';
}

// 结构细部图按需加载：只有点了按钮才会取这一块
document.addEventListener('click', async (event) => {
  const trigger = event.target.closest('[data-open-detail="structure"]');
  if (!trigger) return;
  const slot = document.querySelector('[data-slot="structure"]');
  trigger.disabled = true;
  trigger.textContent = '正在加载…';
  try {
    const mod = await import('../assets/designs/support-detail.js');
    mount(slot, mod.renderSupportDetail());
    trigger.textContent = '支座细部图已打开';
    const state = document.querySelector('#page-state');
    state.dataset.detail = 'ready';
  } catch (error) {
    const state = document.querySelector('#page-state');
    state.dataset.state = 'broken';
    state.dataset.error = `支座细部图加载失败：${error.message}`;
    slot.replaceChildren(el('p', { class: 'badge danger', text: `加载失败：${error.message}` }));
  }
});

try {
  render();
} catch (error) {
  const state = document.querySelector('#page-state');
  state.dataset.state = 'broken';
  state.dataset.error = error.message;
  mount('#app', el('main', { class: 'page' }, el('p', { class: 'badge danger', text: `页面构建失败：${error.message}` })));
}
