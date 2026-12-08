// 一级页：录入。职责是「填一条记录 + 即时校验 + 改值」。
// 导入、批量复核属于二级页入口，这里的任何代码都不应承担它们。
import { STATIONS, VARIABLES, UNITS, validateRecord, coerceValue, describeProblem, formatRecord } from '../app/domain.js';
import { q, h } from '../app/dom.js';
import { getQuickSample } from '../app/samples.js';

const draft = { station: '', observedAt: '', variable: '', value: '' };
let problems = [];
const saved = [];

// BUOY: entry-mount
// options.openSecondary 由启动层注入：一级页只负责发起请求，具体实现属于第二入口。
export function mount(root, options = {}) {
  root.innerHTML = '';
  root.append(buildPage(options));
  refreshHint();
  publish();
}

// BUOY: entry-render
function buildPage(options = {}) {
  const form = h('form', { class: 'panel', id: 'entry-form' }, [
    h('h2', {}, ['录入一条观测记录']),
    h('p', { class: 'sub' }, ['输入过程中即时校验；失焦时按要素量程自动改值。']),
    h('div', { class: 'grid' }, [stationField(), timeField(), variableField(), valueField()]),
    h('div', { class: 'hint', id: 'entry-hint' }, ['']),
    h('div', { class: 'actions' }, [
      h('button', { type: 'submit', id: 'entry-submit' }, ['保存记录']),
      h('select', { id: 'entry-sample-kind' }, [
        h('option', { value: 'valid' }, ['样例：合法记录']),
        h('option', { value: 'invalid' }, ['样例：越界/非数字']),
        h('option', { value: 'coerce' }, ['样例：改值归一化']),
      ]),
      h('button', { type: 'button', class: 'secondary', id: 'entry-sample' }, ['载入样例']),
      h('span', { class: 'status', id: 'entry-status' }, ['']),
    ]),
  ]);
  form.addEventListener('submit', onSubmit);
  const sampleBtn = form.querySelector('#entry-sample');
  sampleBtn.addEventListener('click', onSample);
  const list = h('section', { class: 'panel' }, [
    h('h2', {}, ['本次录入']),
    h('ul', { id: 'entry-list' }, ['暂无记录']),
  ]);
  const more = h('div', { class: 'panel' }, [
    h('h2', {}, ['导入与复核']),
    h('p', { class: 'sub' }, ['批量导入检测、改值留痕的批量复核在二级页完成。']),
    h('div', { class: 'actions' }, [
      h('button', { type: 'button', class: 'secondary', id: 'entry-open-secondary' }, ['打开导入与复核']),
    ]),
  ]);
  more.querySelector('#entry-open-secondary').addEventListener('click', () => {
    if (options.openSecondary) options.openSecondary();
  });
  return h('div', {}, [
    h('h1', {}, ['浮标观测数据录入']),
    h('p', { class: 'sub' }, ['一级页 · 单条录入']),
    form,
    more,
    list,
  ]);
}

// BUOY: entry-field-station
function stationField() {
  const select = h('select', { name: 'station', id: 'field-station', 'data-field': 'station' }, [
    h('option', { value: '' }, ['请选择站号']),
    ...STATIONS.map((s) => h('option', { value: s.code }, [`${s.code} ${s.name}`])),
  ]);
  select.addEventListener('change', onInput);
  return h('label', {}, ['站号', select]);
}

// BUOY: entry-field-time
function timeField() {
  const input = h('input', { type: 'datetime-local', name: 'observedAt', id: 'field-observedAt', 'data-field': 'observedAt' });
  input.addEventListener('input', onInput);
  return h('label', {}, ['观测时间', input]);
}

// BUOY: entry-field-variable
function variableField() {
  const select = h('select', { name: 'variable', id: 'field-variable', 'data-field': 'variable' }, [
    h('option', { value: '' }, ['请选择要素']),
    ...VARIABLES.map((v) => h('option', { value: v }, [`${v}（${UNITS[v]}）`])),
  ]);
  select.addEventListener('change', onInput);
  return h('label', {}, ['要素', select]);
}

// BUOY: entry-field-value
function valueField() {
  const input = h('input', { type: 'text', name: 'value', id: 'field-value', 'data-field': 'value', placeholder: '输入数值' });
  input.addEventListener('input', onInput);
  input.addEventListener('blur', onValueBlur);
  return h('label', {}, ['数值', input]);
}

// BUOY: entry-input
function onInput(event) {
  const field = event.target.dataset.field;
  if (field) draft[field] = event.target.value;
  refreshHint();
}

// BUOY: entry-coerce
// 改值发生在失焦时：把越界/多余小数位归一化，并回写输入框。
function onValueBlur(event) {
  if (!draft.variable || draft.value === '') return;
  const coerced = coerceValue(draft.variable, event.target.value);
  if (String(coerced) !== event.target.value) {
    draft.value = String(coerced);
    event.target.value = draft.value;
    flashField(event.target);
  }
  refreshHint();
}

// BUOY: entry-highlight
function flashField(el) {
  el.classList.remove('data-good', 'data-bad');
  el.classList.add('data-good');
  setTimeout(() => el.classList.remove('data-good'), 1200);
}

// BUOY: entry-refresh-hint
function refreshHint() {
  problems = validateRecord(draft);
  const hint = q('#entry-hint');
  if (!hint) return;
  hint.className = 'hint';
  if (problems.length === 0) {
    hint.textContent = draft.station ? '校验通过，可以保存。' : '';
    if (draft.station) hint.classList.add('good');
  } else {
    hint.textContent = problems.map(describeProblem).join('；');
    hint.classList.add('bad');
  }
  markFields();
  publish();
}

// BUOY: entry-mark-fields
function markFields() {
  for (const field of ['station', 'observedAt', 'variable', 'value']) {
    const el = q(`#field-${field}`);
    if (!el) continue;
    el.classList.toggle('data-bad', problems.some((p) => p.field === field));
  }
}

// BUOY: entry-submit
function onSubmit(event) {
  event.preventDefault();
  refreshHint();
  const status = q('#entry-status');
  if (problems.length > 0) {
    status.className = 'status bad';
    status.textContent = `无法保存：${describeProblem(problems[0])}`;
    publish();
    return;
  }
  saved.push({ ...draft, savedAt: new Date().toISOString() });
  status.className = 'status good';
  status.textContent = `已保存：${formatRecord(draft)}`;
  renderList();
  publish();
}

// BUOY: entry-list
function renderList() {
  const list = q('#entry-list');
  if (!list) return;
  if (saved.length === 0) {
    list.textContent = '暂无记录';
    return;
  }
  list.innerHTML = '';
  for (const rec of saved) list.append(h('li', {}, [formatRecord(rec)]));
}

// BUOY: entry-sample
// 「载入样例」走与真实输入相同的处理路径（赋值 + input/change + blur），不绕过校验与改值。
// 样例在构建期内联为模块常量，点击时同步填充，避免异步竞态。
function onSample() {
  const kind = q('#entry-sample-kind')?.value ?? 'valid';
  const sample = getQuickSample(kind);
  if (sample) fillRecord(sample.record);
}

// BUOY: entry-fill
// 供脚本注入样例：逐字段赋值并触发与真实控件相同的处理路径。
// 下拉框在浏览器里只会触发 change，输入框触发 input；这里按控件类型补发对应事件。
export function fillRecord(record) {
  for (const [field, value] of Object.entries(record)) {
    const el = q(`#field-${field}`);
    if (!el) continue;
    el.value = value;
    const isSelect = el.tagName === 'SELECT';
    el.dispatchEvent(new Event(isSelect ? 'change' : 'input', { bubbles: true }));
    if (field === 'value') el.dispatchEvent(new Event('blur', { bubbles: true }));
  }
}

// BUOY: entry-state
// 暴露表单状态，便于断言两版普通录入行为一致。
export function getState() {
  return {
    draft: { ...draft },
    problems: problems.map((p) => p.code),
    saved: saved.slice(),
    status: (q('#entry-status')?.textContent ?? ''),
    hint: (q('#entry-hint')?.textContent ?? ''),
  };
}

function publish() {
  window.__entryState = getState();
}

// ---------------------------------------------------------------------------
// 「草稿撤销」与「草稿导出」是早期实现，评审后撤掉了入口控件。
// 函数仍在产物里，但已无任何调用方：报告应归为「实现中已没走到」，
// 而不是「应延后到第二入口」。
// BUOY: entry-dead-undo
export function undoLastInput() {
  const last = saved.pop();
  if (!last) return false;
  draft.station = last.station;
  draft.observedAt = last.observedAt;
  draft.variable = last.variable;
  draft.value = last.value;
  refreshHint();
  renderList();
  return true;
}

// BUOY: entry-dead-export
export function exportCurrentDraft() {
  const rows = [draft.station, draft.observedAt, draft.variable, draft.value];
  return rows.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
}
