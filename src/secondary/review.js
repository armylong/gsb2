// 批量复核：只应出现在二级页。打开一级页录入一条记录完全不需要这些代码。
import { AUDITED_FIELDS, formatRecord } from '../app/domain.js';
import { q, h } from '../app/dom.js';
import { getReviewRecords } from '../app/samples.js';

let records = [];
const decisions = new Map();

// BUOY: review-mount
export function mount(root) {
  root.innerHTML = '';
  root.append(buildPage());
  publish();
}

// BUOY: review-render
function buildPage() {
  const table = h('section', { class: 'panel' }, [h('h2', {}, ['待复核记录']), h('div', { id: 'review-result' }, ['尚未载入'])]);
  const actions = h('div', { class: 'actions' }, [
    h('button', { type: 'button', id: 'review-sample' }, ['载入样例']),
    h('button', { type: 'button', id: 'review-submit' }, ['批量提交']),
    h('span', { class: 'status', id: 'review-status' }, ['']),
  ]);
  actions.querySelector('#review-sample').addEventListener('click', onLoadSample);
  actions.querySelector('#review-submit').addEventListener('click', onSubmitBatch);
  return h('div', {}, [
    h('h2', {}, ['二级页 · 批量复核']),
    h('p', { class: 'sub' }, ['逐条确认改值留痕，然后批量提交。']),
    table,
    actions,
  ]);
}

// BUOY: review-sample
function onLoadSample() {
  loadRecords(getReviewRecords());
}

// BUOY: review-submit-handler
function onSubmitBatch() {
  const status = q('#review-status');
  const result = submitBatch();
  if (result.ok) {
    status.className = 'status good';
    status.textContent = `已提交：确认 ${result.counts.approved} 条，退回 ${result.counts.rejected} 条`;
  } else {
    status.className = 'status bad';
    status.textContent = `还有 ${result.pending.length} 条未处理：${result.pending.join('、')}`;
  }
  publish();
}

// BUOY: review-load
// 载入已保存记录并标出需要留痕的字段改动。
export function loadRecords(list) {
  records = list.map((r) => ({
    ...r,
    audited: r.edited ? AUDITED_FIELDS.filter((f) => f === 'value' || f === 'observedAt' || f === 'variable') : [],
  }));
  decisions.clear();
  renderTable();
  publish();
}

// BUOY: review-render-table
function renderTable() {
  const host = q('#review-result');
  if (!host) return;
  if (records.length === 0) {
    host.textContent = '暂无待复核记录';
    return;
  }
  host.innerHTML = '';
  const head = ['编号', '记录', '留痕', '操作'];
  host.append(
    h('table', { id: 'review-table' }, [
      h('tr', {}, head.map((t) => h('th', {}, [t]))),
      ...records.map((r) => reviewRow(r)),
    ]),
  );
}

function reviewRow(r) {
  const ops = h('div', { class: 'ops' }, [
    h('button', { class: 'secondary', 'data-approve': r.id, type: 'button' }, ['确认']),
    h('button', { class: 'secondary', 'data-reject': r.id, type: 'button' }, ['退回']),
  ]);
  ops.addEventListener('click', onDecision);
  const trace = r.audited.length > 0 ? `改值：${r.previousValue} → ${r.value}` : '—';
  return h('tr', { class: r.audited.length > 0 ? 'row-bad' : '', id: `review-row-${r.id}` }, [
    h('td', {}, [r.id]),
    h('td', {}, [formatRecord(r)]),
    h('td', {}, [trace]),
    h('td', {}, [ops]),
  ]);
}

// BUOY: review-decide
function onDecision(event) {
  const approve = event.target?.dataset?.approve;
  const reject = event.target?.dataset?.reject;
  const id = approve ?? reject;
  if (!id) return;
  decisions.set(id, approve ? 'approved' : 'rejected');
  const row = q(`#review-row-${id}`);
  if (row) row.classList.toggle('row-good', !!approve);
  if (row) row.classList.toggle('row-bad', !approve);
  publish();
}

// BUOY: review-submit
// 批量提交：所有记录都已决策才允许。
export function submitBatch() {
  const pending = records.filter((r) => !decisions.has(r.id));
  if (pending.length > 0) return { ok: false, pending: pending.map((r) => r.id) };
  return {
    ok: true,
    counts: {
      approved: records.filter((r) => decisions.get(r.id) === 'approved').length,
      rejected: records.filter((r) => decisions.get(r.id) === 'rejected').length,
    },
  };
}

// BUOY: review-publish
function publish() {
  window.__reviewState = getState();
}

export function getState() {
  return {
    total: records.length,
    decided: [...decisions.entries()].map(([id, v]) => ({ id, v })),
  };
}
