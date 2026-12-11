import type { ConfirmedReport } from '../core/types';
import type { ReviewStore } from '../core/store';
import { formatUm, VERDICT_LABEL } from '../core/units';
import { h, toast } from './dom';

// 报告核对视图（懒加载）。
// public/reports 下随交付带新旧两份报告；冷开不下载，打开本页才 fetch。
const SEED_REPORTS = ['./reports/old-report.json', './reports/new-report.json'];

export function createReportsView(store: ReviewStore): HTMLElement {
  const root = h('div');
  root.append(h('div', { class: 'panel' }, h('h2', { style: 'margin:0 0 6px;font-size:15px' }, '已确认报告核对'), h(
    'p',
    { class: 'hint' },
    '报告确认后不可变：内嵌限值快照与判定结果，即使公差后来作废，旧报告仍可打开逐条核对。'
  )));

  const list = h('div');
  root.append(list);

  const loadBtn = h('button', { class: 'primary' }, '载入交付目录中的新旧样例报告');
  loadBtn.addEventListener('click', async () => {
    for (const url of SEED_REPORTS) {
      try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(String(resp.status));
        const report = (await resp.json()) as ConfirmedReport;
        store.loadExternalReport(report);
      } catch (err) {
        toast(`载入 ${url} 失败：${(err as Error).message}`);
      }
    }
    render();
  });

  function render(): void {
    list.replaceChildren();
    if (store.reports.length === 0) {
      list.append(h('div', { class: 'panel hint' }, '暂无报告。可在「单条复核」页确认，或载入交付样例。'));
      return;
    }
    for (const rpt of store.reports) {
      const detail = h('div', { style: 'display:none' });
      const head = h(
        'div',
        { class: 'row-actions' },
        h(
          'h3',
          {},
          `${rpt.reportId} · ${rpt.toleranceLabel}${rpt.superseded ? '（依据已作废，报告仍可核对）' : ''}`
        ),
        h(
          'span',
          { class: 'hint' },
          `确认时间 ${new Date(rpt.confirmedAt).toLocaleString('zh-CN')} · 共 ${rpt.summary.total} 条：正常 ${rpt.summary.pass} / 超差 ${rpt.summary.fail} / 缺测 ${rpt.summary.missing}`
        ),
        h(
          'button',
          {
            onClick: () => {
              detail.style.display = detail.style.display === 'none' ? 'block' : 'none';
            }
          },
          '展开/收起明细'
        )
      );
      const table = h('table');
      table.append(
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            ...['窗框', '测点', '部位', '单位', '读数', '下限', '上限', '判定', '手写说明'].map((t) =>
              h('th', {}, t)
            )
          )
        )
      );
      const tbody = h('tbody');
      // 大报告只前 200 行 + 超差/缺测全量，避免一次铺上万节点
      const shown = new Set<number>();
      rpt.entries.forEach((e, i) => {
        if (i < 200 || e.verdict !== 'pass') shown.add(i);
      });
      for (const i of shown) {
        const e = rpt.entries[i]!;
        tbody.append(
          h(
            'tr',
            {},
            h('td', {}, e.frameId),
            h('td', { class: 'mono' }, e.pointId),
            h('td', {}, e.name),
            h('td', {}, e.unit),
            h('td', { class: 'mono' }, formatUm(e.readingUm, e.unit)),
            h('td', { class: 'mono' }, formatUm(e.lowerUm, e.unit)),
            h('td', { class: 'mono' }, formatUm(e.upperUm, e.unit)),
            h('td', {}, VERDICT_LABEL[e.verdict]),
            h('td', {}, e.note)
          )
        );
      }
      table.append(tbody);
      detail.append(table, h('div', { class: 'hint', style: 'margin-top:6px' }, `仅展示前 200 条正常记录及全部超差/缺测（${shown.size}/${rpt.entries.length}），完整数据见报告 JSON。`));
      list.append(h('div', { class: 'report-card' }, head, detail));
    }
  }

  store.subscribe(render);
  root.append(h('div', { class: 'panel' }, loadBtn));
  render();
  return root;
}
