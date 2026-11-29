import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import App from './App.vue';
import QuadratMap from './components/QuadratMap.vue';
import ComparisonPanel from './components/ComparisonPanel.vue';
import ParticipationPanel from './components/ParticipationPanel.vue';
import { resetStoreForTest, useAppStore } from './store';
import { dataset } from './data/dataset';
import { buildShareUrl } from './lib/share';
import type { BoxRect } from './types';

const [b1, b2, b3] = dataset.batches;

/** 跟踪所有 App 挂载,每个用例后卸载,避免共享 store 的 watcher 串扰 */
const mountedApps: VueWrapper[] = [];
function mountApp(): VueWrapper {
  const w = mount(App);
  mountedApps.push(w);
  return w;
}

afterEach(() => {
  for (const w of mountedApps) w.unmount();
  mountedApps.length = 0;
});

describe('App 集成:读数状态与小格跟随', () => {
  beforeEach(() => {
    resetStoreForTest();
    window.location.hash = '';
  });

  it('点击小格后详情展示读数,明确 0 与未测可区分', async () => {
    const wrapper = mountApp();
    const maps = wrapper.findAllComponents(QuadratMap);
    expect(maps).toHaveLength(2);

    // 批次一地图里点 Q-A03(读数为 0)
    const a03 = maps[0].find('[data-cell="Q-A03"]');
    await a03.trigger('click');

    const detailText = wrapper.text();
    expect(detailText).toContain('Q-A03');
    expect(detailText).toContain('明确为 0');
    expect(detailText).toContain('明确测到 0,与未测不同');

    // 点未测格 Q-A09
    const a09 = maps[0].find('[data-cell="Q-A09"]');
    await a09.trigger('click');
    expect(wrapper.text()).toContain('当天未测');
    expect(wrapper.text()).toContain('当天时间不够');
  });

  it('切到全未测批次:共同范围消失,补测后恢复且原理由保留', async () => {
    const wrapper = mountApp();
    const store = useAppStore();

    // 批次 B 切到批次三(全未测)
    store.batchBId.value = b3.id;
    await wrapper.vm.$nextTick();

    const cmp = wrapper.findComponent(ComparisonPanel);
    expect(cmp.text()).toContain('当前没有共同范围可比');

    // 在批次三选中 A08 并补测
    store.selectCell('Q-A08');
    store.addRemeasure(b3.id, { cellId: 'Q-A08', value: 5, note: '封闭后补测' });
    await wrapper.vm.$nextTick();

    expect(cmp.text()).toContain('共同范围:');
    expect(cmp.text()).toContain('1 个同编号小格');
    // 批次三原始全未测,补测格在详情里显示“补测读数”标签
    expect(wrapper.text()).toContain('补测读数');
  });

  it('批次切换按编号跟随;被移除的格不就近配对,只提示不在布置内', async () => {
    const wrapper = mountApp();
    const store = useAppStore();

    store.selectCell('Q-A03');
    await wrapper.vm.$nextTick();
    // A03 在两个批次都在(批次二东移了),提示跟随成功
    expect(wrapper.text()).toContain('跟随小格 Q-A03');

    store.selectCell('Q-A01'); // 批次二里被移除
    await wrapper.vm.$nextTick();
    const cardTexts = wrapper.findAll('.batch-card').map((c) => c.text());
    expect(cardTexts[1]).toContain('Q-A01 不在本批次布置内');
    expect(cardTexts[1]).toContain('不做就近配对');
  });

  it('不能用的格补测后带着原理由,手动勾掉进入排除清单', async () => {
    const wrapper = mountApp();
    const store = useAppStore();
    const maps = wrapper.findAllComponents(QuadratMap);

    await maps[0].find('[data-cell="Q-A05"]').trigger('click');
    expect(wrapper.text()).toContain('样方边缘被踩踏');

    store.addRemeasure(b1.id, { cellId: 'Q-A05', value: 9, note: '补测' });
    await wrapper.vm.$nextTick();
    // 补测后原理由仍在
    expect(wrapper.text()).toContain('样方边缘被踩踏');

    store.toggleExcludeCell(b1.id, 'Q-A02');
    await wrapper.vm.$nextTick();
    const participation = wrapper.findComponent(ParticipationPanel);
    await participation.find('button.toggle').trigger('click');
    expect(participation.text()).toContain('手动勾掉');
  });
});

describe('App 集成:框选、缩放与共同范围', () => {
  beforeEach(() => {
    resetStoreForTest();
    window.location.hash = '';
  });

  it('框选只算框内,参与格与面积即时变化', async () => {
    const wrapper = mountApp();
    const store = useAppStore();
    const box: BoxRect = { x: 1, y: 0, w: 2, h: 4 }; // 中心列 col 1,2
    store.setBox(b1.id, box);
    store.setBoxMode(b1.id, 'include');
    await wrapper.vm.$nextTick();
    const participation = wrapper.findComponent(ParticipationPanel);
    await participation.find('button.toggle').trigger('click');

    const text = participation.text();
    // 框内原始有效格:A02,A03,A08,A14,A15,A20,A21(A09 未测排除)→ 7 格 7 m²
    expect(text).toContain('本次参与 7 格');
    expect(text).toContain('实际计入面积 7 m²');
    expect(text).toContain('在框选范围之外');
  });

  it('缩放/平移不改变框选的数据范围', async () => {
    const store = useAppStore();
    const box: BoxRect = { x: 1.5, y: 0.5, w: 3, h: 2 };
    store.setBox(b1.id, box);
    store.setBoxMode(b1.id, 'include');

    store.zoomView(b1.id, 0.5);
    store.zoomView(b1.id, 2);
    expect(store.filters[b1.id].box).toEqual(box);
  });

  it('点差值行可回到对应小格', async () => {
    const wrapper = mountApp();
    const store = useAppStore();
    const cmp = wrapper.findComponent(ComparisonPanel);
    const firstRow = cmp.findAll('tbody .diff-row')[0];
    const cellId = firstRow.findAll('td')[0].text().trim().split(/\s+/)[0];
    await firstRow.trigger('click');
    expect(store.selectedCellId.value).toBe(cellId);
  });
});

describe('App 集成:分享条件重现', () => {
  beforeEach(() => {
    resetStoreForTest();
    window.location.hash = '';
  });

  it('同一数据同一条件,经分享链接往返后对照完全一致', async () => {
    const first = mountApp();
    const store = useAppStore();
    store.toggleExcludeCell(b1.id, 'Q-A06');
    store.setBox(b2.id, { x: 2, y: 0, w: 3, h: 4 });
    store.setBoxMode(b2.id, 'include');
    store.addRemeasure(b1.id, { cellId: 'Q-A09', value: 6, note: '补测' });
    await first.vm.$nextTick();

    const before = first.findComponent(ComparisonPanel).text();
    const url = buildShareUrl({
      datasetId: dataset.id,
      datasetVersion: dataset.version,
      batchA: store.batchAId.value,
      batchB: store.batchBId.value,
      filters: JSON.parse(JSON.stringify(store.filters)),
    });
    const token = url.split('#s=')[1];

    // 同事视角:先把条件清空,再用分享 token 还原
    for (const id of Object.keys(store.filters)) store.resetFilter(id);
    await first.vm.$nextTick();
    expect(store.filters[b1.id].excludedCellIds).toEqual([]);

    const ok = store.importShareToken(token);
    expect(ok).toBe(true);
    await first.vm.$nextTick();

    expect(store.filters[b1.id].excludedCellIds).toEqual(['Q-A06']);
    expect(store.filters[b2.id].box).toEqual({ x: 2, y: 0, w: 3, h: 4 });
    expect(store.filters[b1.id].remeasures[0].value).toBe(6);
    expect(first.findComponent(ComparisonPanel).text()).toBe(before);
  });

  it('数据版本不匹配时拒绝载入', () => {
    const store = useAppStore();
    const badUrl = buildShareUrl({
      datasetId: dataset.id,
      datasetVersion: 999,
      batchA: b1.id,
      batchB: b2.id,
      filters: {},
    });
    const ok = store.importShareToken(badUrl.split('#s=')[1]);
    expect(ok).toBe(false);
  });

  it('挂载时 URL 自带分享参数会自动还原批次与条件', async () => {
    resetStoreForTest();
    const token = buildShareUrl({
      datasetId: dataset.id,
      datasetVersion: dataset.version,
      batchA: b1.id,
      batchB: b3.id,
      filters: {
        ...JSON.parse(JSON.stringify(useAppStore().filters)),
        [b3.id]: { boxMode: 'none', box: null, excludedCellIds: [], remeasures: [{ cellId: 'Q-A08', value: 5, note: '补测' }] },
      },
    }).split('#s=')[1];
    window.location.hash = `#s=${token}`;

    const wrapper = mountApp();
    await wrapper.vm.$nextTick();
    const store = useAppStore();
    expect(store.batchBId.value).toBe(b3.id);
    expect(store.filters[b3.id].remeasures[0]).toMatchObject({ cellId: 'Q-A08', value: 5 });
    expect(wrapper.findComponent(ComparisonPanel).text()).toContain('1 个同编号小格');

    window.location.hash = '';
  });
});

describe('QuadratMap 渲染', () => {
  beforeEach(() => resetStoreForTest());

  it('渲染在格、移除虚影与位移箭头', () => {
    const wrapper = mount(QuadratMap, { props: { batch: b2, tool: 'pan' } });
    expect(wrapper.findAll('[data-cell]')).toHaveLength(b2.cells.length);
    expect(wrapper.findAll('.removed rect')).toHaveLength(4);
    expect(wrapper.findAll('.moved-hints line')).toHaveLength(20);
  });

  it('全未测批次所有格显示未测标记', () => {
    const wrapper = mount(QuadratMap, { props: { batch: b3, tool: 'pan' } });
    const texts = wrapper.findAll('text.cell-value').map((t) => t.text());
    expect(texts.every((t) => t === '—')).toBe(true);
  });

  it('rect 使用标准 SVG 属性名 width/height/stroke-width,不会渲染成 0 尺寸', () => {
    const wrapper = mount(QuadratMap, { props: { batch: b1, tool: 'pan' } });
    const rect = wrapper.find('[data-cell="Q-A02"]').element as SVGElement;
    expect(rect.getAttribute('width')).toBeTruthy();
    expect(Number(rect.getAttribute('width'))).toBeGreaterThan(0);
    expect(rect.getAttribute('height')).toBeTruthy();
    expect(Number(rect.getAttribute('height'))).toBeGreaterThan(0);
    expect(rect.getAttribute('stroke-width')).toBeTruthy();
    // 错误的 camelCase 属性名不应出现
    expect(rect.hasAttribute('w')).toBe(false);
    expect(rect.hasAttribute('h')).toBe(false);
    expect(rect.hasAttribute('strokeWidth')).toBe(false);
  });
});
