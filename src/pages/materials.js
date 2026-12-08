import '../shared/site.css';
import { el, mount, pageHeader, footerNote } from '../shared/util.js';
import { conditionLabel, conditionTone, dateLabel } from '../shared/format.js';
import { sectionNote, bridgeList, stockNote } from '../assets/materials/materials-view/list.js';
import { foundationNotes, noteWeightTotal } from '../assets/materials/standard-docs/foundation-notes.js';
import { checklistStandard, checklistVersion } from '../assets/materials/standard-docs/checklist-standard.js';
import { cyclePlan, planNote } from '../assets/materials/schedule/cycle-plan.js';
import { trafficBands, recordMonths } from '../assets/materials/load-records/traffic-bands.js';
import { erosionNotes, erosionSummary } from '../assets/materials/notes/erosion.js';
import { settlementPoints, settlementNote } from '../assets/materials/notes/settlement.js';
import { escapeHtml } from '../shared/escape.js';

function listTable() {
  return el('table', {},
    el('thead', {}, el('tr', {}, el('th', { text: '编号' }), el('th', { text: '桥梁' }), el('th', { text: '结构类型' }), el('th', { text: '跨径' }), el('th', { text: '评定' }))),
    el('tbody', {}, ...bridgeList.map((b) => el('tr', {},
      el('td', { class: 'mono', text: b.id }),
      el('td', { text: b.name }),
      el('td', { text: b.type }),
      el('td', { class: 'num', text: `${b.span} 米` }),
      el('td', {}, el('span', { class: `badge ${conditionTone(b.condition)}`, text: conditionLabel(b.condition) })),
    ))),
  );
}

function render() {
  const notesHtml = foundationNotes
    .map((n) => `<tr><td class="mono">${escapeHtml(n.code)}</td><td>${escapeHtml(n.text)}</td><td class="num">${n.weight}</td></tr>`)
    .join('');
  const page = el('main', { class: 'page' },
    pageHeader('materials', '材料说明与定检清单', `本页汇总标准条目、备料与排期口径；条目权重合计 ${noteWeightTotal()}，清单版本 ${checklistVersion}。`),
    el('div', { class: 'layout' },
      el('section', { class: 'card' },
        el('h2', { text: '清单范围' }),
        el('p', { class: 'hint', text: sectionNote }),
        listTable(),
        el('p', { class: 'hint', text: stockNote }),
      ),
      el('section', { class: 'card' },
        el('h2', { text: '标准条目' }),
        el('p', { class: 'hint', text: '条目编号沿用地勘资料；权重用于排期排序，不参与结构计算。' }),
        el('table', { html: notesHtml }),
      ),
      el('section', { class: 'card' },
        el('h2', { text: '定检表式' }),
        el('p', { class: 'hint', text: `版本 ${checklistVersion}，按 A–D 四段填写。` }),
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', { text: '段' }), el('th', { text: '项目' }), el('th', { text: '要求' }), el('th', { text: '依据' }))),
          el('tbody', {}, ...checklistStandard.map((c) => el('tr', {},
            el('td', { class: 'mono', text: c.section }),
            el('td', { text: c.name }),
            el('td', { text: c.requirement }),
            el('td', { class: 'mono', text: c.basis }),
          ))),
        ),
      ),
      el('section', { class: 'card' },
        el('h2', { text: '排期与流量' }),
        el('p', { class: 'hint', text: planNote }),
        el('div', { class: 'grid-2' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', { text: '月份' }), el('th', { text: '重点' }), el('th', { text: '桥梁数' }), el('th', { text: '班组' }))),
            el('tbody', {}, ...cyclePlan.map((p) => el('tr', {},
              el('td', { class: 'mono', text: p.month }),
              el('td', { text: p.focus }),
              el('td', { class: 'num', text: p.sites }),
              el('td', { text: p.crew }),
            ))),
          ),
          el('div', {},
            el('table', {},
              el('thead', {}, el('tr', {}, el('th', { text: '车流构成' }), el('th', { text: '占比' }), el('th', { text: '说明' }))),
              el('tbody', {}, ...trafficBands.map((t) => el('tr', {},
                el('td', { text: t.band }), el('td', { class: 'num', text: `${t.share}%` }), el('td', { text: t.note }),
              ))),
            ),
            el('p', { class: 'hint', text: `统计月份：${recordMonths.join('、')}` }),
          ),
        ),
      ),
      el('section', { class: 'card' },
        el('h2', { text: '补充记录' }),
        el('p', { class: 'hint', text: erosionSummary }),
        el('div', { class: 'grid-2' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', { text: '桥梁' }), el('th', { text: '部位' }), el('th', { text: '等级' }), el('th', { text: '记录' }))),
            el('tbody', {}, ...erosionNotes.map((n) => el('tr', {},
              el('td', { class: 'mono', text: n.station }), el('td', { text: n.part }), el('td', { text: n.grade }), el('td', { text: n.note }),
            ))),
          ),
          el('div', {},
            el('table', {},
              el('thead', {}, el('tr', {}, el('th', { text: '点号' }), el('th', { text: '位置' }), el('th', { text: '累计沉降' })), el('tbody', {}, ...settlementPoints.map((p) => el('tr', {},
                el('td', { class: 'mono', text: p.id }), el('td', { text: p.place }), el('td', { class: 'num', text: `${p.delta} ${p.unit}` }),
              )))),
            ),
            el('p', { class: 'hint', text: settlementNote }),
          ),
        ),
      ),
      el('section', { class: 'card' },
        el('h2', { text: '资料索引' }),
        el('p', { class: 'hint', text: `最近定检计划从 ${dateLabel('2026-12-02')} 起执行，涉及桥梁 ${bridgeList.length} 座。` }),
      ),
    ),
    footerNote('materials'),
  );
  mount('#app', page);
  document.querySelector('#page-state').dataset.state = 'ready';
}

try {
  render();
} catch (error) {
  const state = document.querySelector('#page-state');
  state.dataset.state = 'broken';
  state.dataset.error = error.message;
  mount('#app', el('main', { class: 'page' }, el('p', { class: 'badge danger', text: `页面构建失败：${error.message}` })));
}
