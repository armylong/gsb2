import Papa from 'papaparse';
import { validateRecord, describeProblem, isKnownStation } from '../app/domain.js';
import { q, h } from '../app/dom.js';
import { getImportCsv } from '../app/samples.js';

let parsed = null;
let importResult = null;

// BUOY: import-mount
export function mount(root) {
  root.innerHTML = '';
  root.append(buildPage());
  publish();
}

// BUOY: import-render
function buildPage() {
  const box = h('textarea', { id: 'import-input', placeholder: '粘贴 CSV，或以 station,observedAt,variable,value 为表头' });
  const form = h('form', { class: 'panel', id: 'import-form' }, [
    h('h2', {}, ['导入检测']),
    h('p', { class: 'sub' }, ['解析 CSV 并逐行检测：缺字段、非数字、超量程、未知站号。']),
    box,
    h('div', { class: 'actions' }, [
      h('button', { type: 'submit', id: 'import-check' }, ['开始检测']),
      h('button', { type: 'button', class: 'secondary', id: 'import-sample' }, ['载入样例']),
      h('span', { class: 'status', id: 'import-status' }, ['']),
    ]),
  ]);
  form.addEventListener('submit', onCheck);
  form.querySelector('#import-sample').addEventListener('click', onLoadSample);
  const table = h('section', { class: 'panel' }, [h('h2', {}, ['检测结果']), h('div', { id: 'import-result' }, ['尚未检测'])]);
  return h('div', {}, [h('h2', {}, ['二级页 · 导入']), form, table]);
}

// BUOY: import-parse
// CSV 解析单独一层，方便导入检测和批量复核共用解析细节。
export function parseCsv(text) {
  const out = Papa.parse(text.trim(), { header: true, skipEmptyLines: true });
  return { rows: out.data, errors: out.errors.map((e) => e.message) };
}

// BUOY: import-sample
function onLoadSample() {
  const box = q('#import-input');
  if (box) box.value = getImportCsv();
}

// BUOY: import-detect
// 逐行检测：复用一级页同一套 validateRecord，另加站号存在性检查。
export function detectRows(rows) {
  return rows.map((row, index) => {
    const problems = validateRecord(row);
    if (row.station && !isKnownStation(row.station)) {
      problems.push({ field: 'station', code: 'unknown-station' });
    }
    return { line: index + 2, row, problems, ok: problems.length === 0 };
  });
}

// BUOY: import-check-handler
function onCheck(event) {
  event.preventDefault();
  const text = q('#import-input')?.value ?? '';
  const status = q('#import-status');
  parsed = parseCsv(text);
  if (parsed.rows.length === 0) {
    status.className = 'status bad';
    status.textContent = '没有可解析的数据行';
    return;
  }
  importResult = detectRows(parsed.rows);
  const bad = importResult.filter((r) => !r.ok).length;
  status.className = bad === 0 ? 'status good' : 'status bad';
  status.textContent = `共 ${importResult.length} 行，${bad} 行有问题`;
  renderResult();
  publish();
}

// BUOY: import-render-result
function renderResult() {
  const host = q('#import-result');
  if (!host || !importResult) return;
  host.innerHTML = '';
  const head = ['行', '站号', '时间', '要素', '数值', '检测'];
  const table = h('table', { id: 'import-table' }, [
    h('tr', {}, head.map((t) => h('th', {}, [t]))),
    ...importResult.map((r) => rowNode(r)),
  ]);
  host.append(table);
}

function rowNode(r) {
  return h('tr', { class: r.ok ? '' : 'row-bad' }, [
    h('td', {}, [String(r.line)]),
    h('td', {}, [r.row.station ?? '']),
    h('td', {}, [r.row.observedAt ?? '']),
    h('td', {}, [r.row.variable ?? '']),
    h('td', {}, [String(r.row.value ?? '')]),
    h('td', {}, [r.ok ? '通过' : r.problems.map(describeProblem).join('；')]),
  ]);
}

// BUOY: import-publish
function publish() {
  window.__importState = getState();
}

export function getState() {
  return {
    parsedRows: parsed?.rows.length ?? 0,
    parseErrors: parsed?.errors ?? [],
    detected: importResult?.map((r) => ({ line: r.line, ok: r.ok, codes: r.problems.map((p) => p.code) })) ?? [],
  };
}
