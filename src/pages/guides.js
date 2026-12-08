import '../shared/site.css';
import { el, mount, pageHeader, footerNote } from '../shared/util.js';
import { loadAtlas, loadGraph } from '../assets/guides/atlas-loader.js';
import { assertAtlas } from '../shared/guard.js';

import { bridgeSvg } from '../shared/bridge-svg.js';
import { sectionNote, bridgeList, stockNote } from '../assets/materials/guides-view/list.js';
import { cadence, guideIntro } from '../assets/guides/checklist.js';
import { conditionLabel, conditionTone } from '../shared/format.js';

function summaryTiles(meta) {
  return el('div', { class: 'grid-2' },
    el('div', { class: 'card' },
      el('div', { class: 'metric-label', text: '图解版本' }),
      el('div', { class: 'metric', text: meta.version }),
      el('div', { class: 'muted', text: `共 ${meta.stations} 个点位` }),
    ),
    el('div', { class: 'card' },
      el('div', { class: 'metric-label', text: '说明' }),
      el('div', { text: meta.note }),
    ),
  );
}

function render() {
  const page = el('main', { class: 'page' },
    pageHeader('guides', '巡检图解', guideIntro),
    el('div', { class: 'layout' },
      el('section', { class: 'card' },
        el('h2', { class: 'atlas-title', text: '图集' }),
        el('p', { class: 'hint', text: '点击下方按钮后才会请求图集数据与点位图。' }),
        el('div', { class: 'row-actions' },
          el('button', { class: 'button', type: 'button', id: 'open-atlas', text: '打开巡检图集' }),
          el('span', { class: 'muted', text: '图集文件与点位渲染模块单独拆分加载。' }),
        ),
        el('div', { class: 'panel-slot', id: 'atlas-slot' }),
      ),
      el('section', { class: 'card' },
        el('h2', { text: '图解副本清单' }),
        el('p', { class: 'hint', text: sectionNote }),
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', { text: '编号' }), el('th', { text: '桥梁' }), el('th', { text: '结构类型' }), el('th', { text: '跨径' }), el('th', { text: '评定' }))),
          el('tbody', {}, ...bridgeList.map((b) => el('tr', {},
            el('td', { class: 'mono', text: b.id }), el('td', { text: b.name }), el('td', { text: b.type }),
            el('td', { class: 'num', text: `${b.span} 米` }),
            el('td', {}, el('span', { class: `badge ${conditionTone(b.condition)}`, text: conditionLabel(b.condition) })),
          ))),
        ),
        el('p', { class: 'hint', text: stockNote }),
      ),
      el('section', { class: 'card' },
        el('h2', { text: '结构剖面' }),
        el('div', { html: bridgeSvg() }),
        el('div', { class: 'guide-legend' },
          el('span', { text: '桥面系：铺装、伸缩缝、排水' }),
          el('span', { text: '上部结构：主梁、横隔板' }),
          el('span', { text: '下部结构：墩身、基础、支座' }),
        ),
      ),
      el('section', { class: 'card' },
        el('h2', { text: '定检要点与频次' }),
        el('div', { class: 'grid-2' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', { text: '部位' }), el('th', { text: '检查内容' }), el('th', { text: '频次' }))),
            el('tbody', {}, ...cadence.map((c) => el('tr', {},
              el('td', { text: c.part }), el('td', { text: c.items }), el('td', { class: 'mono', text: c.cycle }),
            ))),
          ),
          el('div', {},
            el('p', { class: 'hint', text: '桥梁级处置建议随图集一起加载，点开上方按钮后显示。' }),
            el('div', { id: 'inspection-rows' }),
          ),
        ),
      ),
    ),
    footerNote('guides'),
  );
  mount('#app', page);
  const state = document.querySelector('#page-state');
  state.dataset.state = 'ready';
  document.querySelector('#open-atlas').addEventListener('click', openAtlas);
}

async function openAtlas() {
  const trigger = document.querySelector('#open-atlas');
  const slot = document.querySelector('#atlas-slot');
  trigger.disabled = true;
  trigger.textContent = '正在加载图集…';
  try {
    const data = await loadAtlas();
    const graph = await loadGraph(data);
    // ledger-scenario:rows-begin
    const { inspectionRows, inspectionFooter } = await import('../assets/guides/inspection-rows.js');
    // ledger-scenario:rows-end
    // ledger-scenario:legend-begin
    const { routeLegend } = await import('../assets/guides/atlas-legend.js');
    // ledger-scenario:legend-end
    slot.replaceChildren(
      summaryTiles(data.meta),
      el('div', { class: 'card panel-inner' },
        el('div', { html: graph }),
        // ledger-scenario:legend-slot-begin
        routeLegend(data),
        // ledger-scenario:legend-slot-end
      ),
      el('div', { class: 'card panel-inner' },
        el('h2', { text: '路线与点位' }),
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', { text: '编号' }), el('th', { text: '点位' }), el('th', { text: '里程' }), el('th', { text: '等级' }), el('th', { text: '复检重点' }))),
          el('tbody', {}, ...data.anchors.map((a) => el('tr', {},
            el('td', { class: 'mono', text: a.code }), el('td', { text: a.name }), el('td', { class: 'mono', text: `K${Math.round(a.y / 12)}+${a.x}` }),
            el('td', {}, el('span', { class: `badge ${a.grade === '四类' ? 'muted' : a.grade === '三类' ? 'danger' : 'info'}`, text: a.grade })),
            el('td', { text: a.focus }),
          ))),
        ),
      ),
      el('div', { class: 'card panel-inner' },
        el('h2', { text: '桥梁级处置建议' }),
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', { text: '桥梁' }), el('th', { text: '部位' }), el('th', { text: '等级' }), el('th', { text: '处置' }))),
          el('tbody', {}, ...inspectionRows.map((r) => el('tr', {},
            el('td', { class: 'mono', text: r.station }), el('td', { text: r.part }),
            el('td', {}, el('span', { class: `badge ${r.level === '四级' ? 'muted' : r.level === '三级' ? 'danger' : 'warn'}`, text: r.level })),
            el('td', { text: r.action }),
          ))),
        ),
        el('p', { class: 'hint', text: inspectionFooter }),
      ),
    );
    trigger.textContent = '巡检图集已打开';
    const state = document.querySelector('#page-state');
    state.dataset.state = 'ready';
    state.dataset.atlas = 'ready';
  } catch (error) {
    const state = document.querySelector('#page-state');
    state.dataset.state = 'broken';
    state.dataset.error = `图集加载失败：${error.message}`;
    trigger.textContent = '巡检图集加载失败';
    slot.replaceChildren(el('p', { class: 'badge danger', text: `图集加载失败：${error.message}` }));
  }
}


try {
  render();
} catch (error) {
  const state = document.querySelector('#page-state');
  state.dataset.state = 'broken';
  state.dataset.error = error.message;
  mount('#app', el('main', { class: 'page' }, el('p', { class: 'badge danger', text: `页面构建失败：${error.message}` })));
}
