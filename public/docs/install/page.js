/* 安装说明页逻辑：独立于目录页；只有本页请求后才取 data.json。
 *
 * 模块脚本在 head 中同步/模块化加载：执行到这里说明 HTML 已解析、样式已可用，
 * 页面的“正在读取…”占位此刻可见。实测取这个绝对时间作为“加载态出现”。 */
const $ = (sel) => document.querySelector(sel);
const t0 = performance.now();
document.documentElement.dataset.docShownAt = String(Date.now());

const el = {
  loading: $('#loading-note'),
  intro: $('#intro'),
  figures: $('#figures'),
  stepsBlock: $('#steps-block'),
  steps: $('#steps'),
  torqueBlock: $('#torque-block'),
  torqueBody: $('#torque-body'),
  leakBlock: $('#leak-block'),
  leakBody: $('#leak-body'),
  leakSummary: $('#leak-summary'),
  checklistBlock: $('#checklist-block'),
  checklist: $('#checklist'),
  notesBlock: $('#notes-block'),
  notes: $('#notes'),
  factSteps: $('#fact-steps'),
  factMinutes: $('#fact-minutes'),
};

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

function verdictTag(v) {
  const cls = v === '合格' || v === '通过' || v === '完成' ? 'ok' : v === '复检' || v === '待复核' ? 'warn' : 'bad';
  return `<span class="tag ${cls}">${v}</span>`;
}

function render(data) {
  el.loading.hidden = true;
  el.intro.hidden = false;

  const totalMinutes = data.steps.reduce((n, s) => n + s.minutes, 0);
  el.factSteps.textContent = `${data.steps.length} 道`;
  el.factMinutes.textContent = `${Math.floor(totalMinutes / 60)} 小时 ${totalMinutes % 60} 分`;

  el.intro.innerHTML = `
    <p class="cover-lead-inline">${data.notes[0]}</p>`;

  el.steps.innerHTML = data.steps.map((s) => `
    <li data-no="${s.no}">
      <div class="step-head">
        <h3>${s.title}</h3>
        <span class="step-tag">${s.owner}</span>
      </div>
      <p class="step-detail">${s.detail}</p>
      <p class="step-meta">约 ${s.minutes} min · 证据 ${s.evidence}</p>
    </li>`).join('');
  el.stepsBlock.hidden = false;

  el.torqueBody.innerHTML = data.torque.rows.map((row) => `
    <tr>
      <td>${row.part}</td>
      <td>${row.spec}</td>
      <td>${row.nominalNm}</td>
      <td>${row.minNm}</td>
      <td>${row.maxNm}</td>
      <td>${row.material}</td>
      <td>${row.note}</td>
    </tr>`).join('');
  el.torqueBlock.hidden = false;

  const passed = data.leakTest.rows.filter((r) => r.verdict === '合格').length;
  const failed = data.leakTest.rows.length - passed;
  el.leakSummary.innerHTML = `
    <span>样本 <strong>${data.leakTest.sampleCount}</strong> 次</span>
    <span>合格 <strong>${passed}</strong></span>
    <span>复检 <strong>${failed}</strong></span>
    <span>判定线 <strong>${data.leakTest.limitPa} Pa</strong></span>`;
  el.leakBody.innerHTML = data.leakTest.rows.map((r) => `
    <tr>
      <td>${r.run}</td>
      <td>${r.vacuumPa}</td>
      <td>${r.risePa}</td>
      <td>${r.temperatureC}</td>
      <td>${verdictTag(r.verdict)}</td>
      <td>${r.operator}</td>
      <td>${r.timestamp.slice(11, 19)}</td>
    </tr>`).join('');
  el.leakBlock.hidden = false;

  el.checklist.innerHTML = data.checklist.map((c) => `
    <label class="check">
      <span class="check-box" aria-hidden="true">${c.result === '通过' ? '✓' : ''}</span>
      <span>${c.item}
        <br><span class="muted">${c.category}${c.required ? ' · 必检' : ' · 选检'}</span>
        ${c.result === '待复核' ? '<br><span class="warn-text">待复核</span>' : ''}
      </span>
    </label>`).join('');
  el.checklistBlock.hidden = false;

  el.notes.innerHTML = data.notes.map((n) => `<li>${n}</li>`).join('');
  el.notesBlock.hidden = false;

  el.figures.hidden = false;

  document.documentElement.dataset.readyAt = String(Math.round(performance.now() - t0));
  window.dispatchEvent(new CustomEvent('doc:ready', {
    detail: { doc: 'install', elapsedMs: Math.round(performance.now() - t0) },
  }));
}

function showError(err) {
  el.loading.textContent = `安装数据加载失败：${err.message}。请稍后重试或返回目录。`;
  el.loading.style.borderColor = '#f1c6c6';
  el.loading.style.background = '#fdeeee';
  el.loading.style.color = '#991b1b';
  document.documentElement.dataset.readyAt = 'error';
  window.dispatchEvent(new CustomEvent('doc:error', {
    detail: { doc: 'install', message: String(err.message || err) },
  }));
}

async function load() {
  const res = await fetch('/docs/install/data.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  render(await res.json());
}

load().catch(showError);

// 供自动化测量：内容是否可见，以及“页面开始渲染（加载占位出现）”的延迟
window.__doc = {
  name: 'install',
  ready: () => document.documentElement.dataset.readyAt !== undefined && document.documentElement.dataset.readyAt !== 'error',
  shownAt: () => Number(document.documentElement.dataset.docShownAt || 0),
};
