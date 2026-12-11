import type { ReviewStore } from '../core/store';
import type { PointDef, PointState } from '../core/types';
import { formatUm, parseToUm, roundedDisplayUm } from '../core/units';
import { h, toast } from './dom';
import { VirtualGrid, type GridColumn } from './grid';
import { runBatch } from './batch-runner';

interface Row {
  def: PointDef;
  state: PointState;
}

type FilterVerdict = 'all' | 'pass' | 'fail' | 'missing' | 'stale' | 'voided';

/** 单条复核 + 整批判定主视图。 */
export function createReviewView(store: ReviewStore): HTMLElement {
  const root = h('div');
  let filter: FilterVerdict = 'all';
  let frameFilter = 'all';
  const navSamples: number[] = [];
  // 暴露给性能脚本与端到端测试取数
  (window as unknown as Record<string, unknown>).__navSamples = navSamples;
  (window as unknown as Record<string, unknown>).__reviewStore = store;

  // ---------- 操作面板 ----------
  const tolSelect = h('select') as HTMLSelectElement;
  function fillToleranceOptions(): void {
    tolSelect.replaceChildren(
      ...store.toleranceSets.map((t) => {
        const opt = h('option', { value: t.id }, `${t.label}${t.active ? '' : '（已作废）'}`);
        if (t.id === store.activeToleranceId) opt.setAttribute('selected', '');
        if (!t.active) (opt as HTMLOptionElement).disabled = true;
        return opt;
      })
    );
  }
  fillToleranceOptions();
  tolSelect.addEventListener('change', () => {
    store.setActiveTolerance(tolSelect.value);
    toast('已切换判定口径，请重新整批判定；旧判定保留并标注来源公差');
  });

  const frameSelect = h('select') as HTMLSelectElement;
  frameSelect.append(h('option', { value: 'all' }, '全部窗框'));
  for (const f of store.job.frames.slice(0, 220)) {
    frameSelect.append(h('option', { value: f.frameId }, `${f.frameId}（${f.model}）`));
  }
  frameSelect.addEventListener('change', () => {
    frameFilter = frameSelect.value;
    rebuildRows();
  });

  const filterSelect = h('select') as HTMLSelectElement;
  for (const [v, label] of [
    ['all', '全部'],
    ['missing', '仅缺测'],
    ['fail', '仅超差'],
    ['pass', '仅正常'],
    ['stale', '仅判定过期'],
    ['voided', '仅旧公差判定']
  ] as const) {
    filterSelect.append(h('option', { value: v }, label));
  }
  filterSelect.addEventListener('change', () => {
    filter = filterSelect.value as FilterVerdict;
    rebuildRows();
  });

  const progressBar = h('div', { class: 'progress' }, h('div')) as HTMLElement;
  const progressInner = progressBar.firstElementChild as HTMLElement;
  const delayInput = h('input', {
    type: 'number',
    value: '0',
    min: '0',
    style: 'width:90px',
    title: '模拟结果晚回来（毫秒），用于验证过期防护'
  }) as HTMLInputElement;

  const batchBtn = h('button', { class: 'primary' }, '整批判定（worker）');
  batchBtn.addEventListener('click', async () => {
    const delay = Number(delayInput.value) || 0;
    batchBtn.disabled = true;
    const handle = runBatch(store, store.activeToleranceId, {
      artificialDelayMs: delay,
      onProgress: (p) => (progressInner.style.width = `${(p * 100).toFixed(1)}%`)
    });
    try {
      const r = await handle.promise;
      progressInner.style.width = '100%';
      toast(
        `整批判定完成：写入 ${r.applied} 条，过期跳过 ${r.skipped} 条（更正过的读数未被覆盖）`
      );
    } catch (err) {
      toast(`判定失败：${(err as Error).message}`);
    } finally {
      batchBtn.disabled = false;
    }
  });

  const voidBtn = h('button', {}, '作废现行公差（演示）');
  voidBtn.addEventListener('click', () => {
    store.voidTolerance(store.activeToleranceId);
    const next = store.toleranceSets.find((t) => t.active);
    if (next) {
      store.setActiveTolerance(next.id);
      tolSelect.value = next.id;
    }
    toast('旧公差已作废；按旧公差得出的判定保留并显示「已作废」徽标');
  });

  const undoBtn = h('button', {}, '撤销上次手工改动 (Ctrl+Z)');
  undoBtn.addEventListener('click', () => doUndo());

  const confirmBtn = h('button', {}, '确认当前口径报告');
  confirmBtn.addEventListener('click', () => {
    try {
      const rpt = store.confirmReport(store.activeToleranceId);
      toast(`报告 ${rpt.reportId} 已确认并锁定（${rpt.summary.pass}/${rpt.summary.total} 正常）`);
    } catch (err) {
      toast((err as Error).message);
    }
  });

  const panel = h(
    'div',
    { class: 'panel' },
    h(
      'div',
      { class: 'row-actions' },
      h('span', { class: 'hint' }, '公差口径：'),
      tolSelect,
      batchBtn,
      h('label', { class: 'hint' }, ' 结果延迟ms ', delayInput),
      voidBtn,
      undoBtn,
      confirmBtn,
      progressBar
    ),
    h(
      'div',
      { class: 'filters', style: 'margin-top:8px' },
      h('label', {}, '窗框 ', frameSelect),
      h('label', {}, '核对视图 ', filterSelect),
      h(
        'span',
        { class: 'hint' },
        '方向键/Enter/Tab 切格；读数单位跟随测点；显示列只做舍入展示，判定始终按整数微米与含端点限值'
      )
    )
  );

  function doUndo(): void {
    const entry = store.undo();
    if (entry) toast(`已撤销「${entry.kind === 'reading' ? '读数更正' : '手写说明'}」，其他测点判定保留`);
    else toast('没有可撤销的手工改动');
  }

  // ---------- 网格 ----------
  const columns: GridColumn<Row>[] = [
    {
      key: 'frameId',
      title: '窗框编号 / 型号',
      width: 150,
      render: (r) => `${r.def.frameId} · ${r.def.model}`
    },
    { key: 'pointId', title: '测点', width: 90, render: (r) => r.def.pointId },
    { key: 'name', title: '部位', width: 110, render: (r) => r.def.name },
    {
      key: 'unit',
      title: '单位',
      width: 56,
      render: (r) => r.def.unit
    },
    {
      key: 'reading',
      title: '读数（录入）',
      width: 130,
      render: (r) => (r.state.readingUm === null ? '' : formatUm(r.state.readingUm, r.def.unit)),
      editable: {
        value: (r) =>
          r.state.readingUm === null ? '' : formatUm(r.state.readingUm, r.def.unit),
        invalid: (text, r) => {
          if (text.trim() === '') return false;
          try {
            parseToUm(text, r.def.unit);
            return false;
          } catch {
            return true;
          }
        },
        onCommit: (r, text) => {
          try {
            const um = parseToUm(text, r.def.unit);
            store.updateReading(r.def.pointId, um);
          } catch (err) {
            toast((err as Error).message);
          }
        }
      }
    },
    {
      key: 'display',
      title: '页面舍入显示（不参与判定）',
      width: 150,
      render: (r) => roundedDisplayUm(r.state.readingUm, r.def.unit)
    },
    {
      key: 'previous',
      title: '更正前读数',
      width: 120,
      render: (r) =>
        r.state.previousReadingUm === null
          ? '—'
          : formatUm(r.state.previousReadingUm, r.def.unit)
    },
    {
      key: 'verdict',
      title: '判定 / 口径',
      width: 170,
      render: (r) => {
        const s = r.state;
        const text = store.verdictText(s);
        return text;
      }
    },
    {
      key: 'note',
      title: '手写说明（组词结束后提交）',
      width: 220,
      render: (r) => r.state.note,
      editable: {
        value: (r) => r.state.note,
        onCommit: (r, text) => store.saveNote(r.def.pointId, text)
      }
    }
  ];

  const grid = new VirtualGrid<Row>({
    getRowId: (r) => r.def.pointId,
    columns,
    rowHeight: 30,
    onNavigation: (ms) => {
      navSamples.push(ms);
      if (navSamples.length > 5000) navSamples.shift();
    }
  });

  let currentRows: Row[] = [];

  function matches(row: Row): boolean {
    if (frameFilter !== 'all' && row.def.frameId !== frameFilter) return false;
    if (filter === 'all') return true;
    if (filter === 'voided') return store.isVoidedVerdict(row.state) && !store.isStale(row.state);
    const v = store.effectiveVerdict(row.state);
    return v === filter;
  }

  function rebuildRows(): void {
    const rows: Row[] = [];
    for (const state of store.states) {
      const def = store.getDef(state.pointId);
      const row = { def, state };
      if (matches(row)) rows.push(row);
    }
    currentRows = rows;
    grid.setRows(rows);
  }

  // store 变化（判定回来、撤销、公差作废）后只刷新可见行内容；
  // 组词中的 input 由 grid 内部草稿缓存保护。过滤条件没变就不重建 5 万行数组。
  const unsubscribe = store.subscribe(() => {
    fillToleranceOptions();
    grid.refresh(currentRows);
  });

  // 全局撤销：Ctrl/Cmd+Z，组词中不触发（避免打断中文输入）
  function onKey(e: KeyboardEvent): void {
    const composing = (e as KeyboardEvent).isComposing;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !composing) {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' && (target as HTMLInputElement).dataset.cellId) {
        // 单元格先自行处理：input 未做历史栈，交给 store 撤销最近一次手工改动
      }
      e.preventDefault();
      doUndo();
    }
  }
  window.addEventListener('keydown', onKey);

  root.append(panel, grid.el);
  rebuildRows();

  // 视图卸载清理（SPA 切 tab 时）
  const obs = new MutationObserver(() => {
    if (!document.body.contains(root)) {
      unsubscribe();
      window.removeEventListener('keydown', onKey);
      grid.destroy();
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
  return root;
}
