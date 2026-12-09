import { sanitizeHtml } from './sanitizer';
import { ATTACK_CASES, BENIGN_SAMPLE } from './attacks';
import { runAll, installProbes, type CaseResult } from './testrunner';
import './style.css';

const $ = <T extends HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`missing element ${sel}`);
  return el;
};

// ── 标签页切换 ────────────────────────────────────────────
for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'))) {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${btn.dataset.tab}`));
  });
}

// ── 样本载入 ──────────────────────────────────────────────
const input = $('#input') as HTMLTextAreaElement;
const sampleSelect = $('#sample-select') as HTMLSelectElement;
const attackGroup = $('#attack-samples') as HTMLOptGroupElement;
for (const c of ATTACK_CASES) {
  const opt = document.createElement('option');
  opt.value = c.id;
  opt.textContent = `${c.id} ${c.category}:${c.description}`;
  attackGroup.appendChild(opt);
}
sampleSelect.addEventListener('change', () => {
  if (sampleSelect.value === 'benign') input.value = BENIGN_SAMPLE;
  else {
    const c = ATTACK_CASES.find((x) => x.id === sampleSelect.value);
    if (c) input.value = c.payload;
  }
});

// ── 净化与预览 ────────────────────────────────────────────
const KIND_LABEL: Record<string, string> = {
  'element-removed': '危险元素移除',
  'element-unwrapped': '未知元素拆壳',
  'namespace-removed': '命名空间拦截',
  'attribute-removed': '属性移除',
  'attribute-sanitized': '属性改写',
  'comment-removed': '注释移除',
  'node-removed': '节点移除',
};

function renderRisks(risks: ReturnType<typeof sanitizeHtml>['risks']): void {
  const box = $('#risks');
  $('#risk-count').textContent = String(risks.length);
  if (risks.length === 0) {
    box.innerHTML = '<p class="muted">未拦截任何风险项 —— 输入全部合法</p>';
    return;
  }
  box.textContent = '';
  const ul = document.createElement('ul');
  for (const r of risks) {
    const li = document.createElement('li');
    const head = document.createElement('span');
    head.className = 'risk-kind';
    head.textContent = `[${KIND_LABEL[r.kind] ?? r.kind}] ${r.tag ? `<${r.tag}> ` : ''}${r.attribute ? `@${r.attribute} ` : ''}— ${r.reason}`;
    const snip = document.createElement('code');
    snip.textContent = r.snippet;
    li.append(head, snip);
    ul.appendChild(li);
  }
  box.appendChild(ul);
}

function doSanitize(): void {
  const result = sanitizeHtml(input.value);
  $('#output').textContent = result.html || '(输出为空)';
  renderRisks(result.risks);
  const badge = $('#idem-badge');
  badge.classList.remove('hidden');
  badge.textContent = result.idempotent ? `✓ 幂等稳定(${result.rounds} 轮达不动点)` : '✗ 幂等校验未通过';
  badge.classList.toggle('ok', result.idempotent);
  badge.classList.toggle('bad', !result.idempotent);
  // 沙箱预览:srcdoc 注入,帧内禁脚本/表单/弹窗/同源访问
  ($('#preview') as HTMLIFrameElement).srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{font:14px/1.7 -apple-system,"PingFang SC",sans-serif;margin:16px;color:#1f2329}
    table{border-collapse:collapse}th,td{border:1px solid #bbb;padding:4px 10px}
    pre{background:#f5f5f5;padding:8px;overflow:auto}code{font-family:Menlo,monospace}
    blockquote{border-left:3px solid #ccc;margin:0;padding-left:12px;color:#555}
    a{color:#096dd9}</style></head><body>${result.html}</body></html>`;
}

$('#btn-sanitize').addEventListener('click', doSanitize);
input.value = BENIGN_SAMPLE;
doSanitize();

// ── 安全测试 ──────────────────────────────────────────────
$('#case-count').textContent = String(ATTACK_CASES.length);
installProbes();

function renderRow(r: CaseResult): void {
  const tbody = $('#test-tbody');
  const tr = document.createElement('tr');
  tr.dataset.caseId = r.id;
  tr.className = r.passed ? 'pass' : 'fail';
  const problems = [...r.executions, ...r.popups, ...r.externalRequests];
  tr.innerHTML = `
    <td></td><td></td><td></td><td></td><td></td><td></td>`;
  const cells = tr.children;
  cells[0].textContent = r.id;
  cells[1].textContent = r.category;
  cells[2].textContent = r.description;
  cells[2].setAttribute('title', r.sanitizedHtml);
  cells[3].textContent = String(r.risksFound);
  cells[4].textContent = r.idempotent ? '✓' : '✗';
  cells[5].textContent = r.passed ? '✓ 零执行' : `✗ ${problems.join('; ') || '幂等漂移'}`;
  tbody.appendChild(tr);
}

async function runTests(): Promise<void> {
  const tbody = $('#test-tbody');
  tbody.textContent = '';
  const summary = $('#test-summary');
  summary.dataset.done = 'false';
  summary.textContent = '测试运行中…';
  const mount = $('#test-mount');
  const results = await runAll(ATTACK_CASES, mount, (_done, _total, r) => renderRow(r));
  const failed = results.filter((r) => !r.passed);
  summary.dataset.done = 'true';
  summary.dataset.failed = String(failed.length);
  summary.dataset.total = String(results.length);
  summary.textContent = failed.length === 0
    ? `✓ 全部 ${results.length} 类高阶绕过用例通过:零脚本执行、零弹窗、零非预期外联、幂等稳定`
    : `✗ ${failed.length}/${results.length} 用例未通过:${failed.map((f) => f.id).join(', ')}`;
  summary.className = `summary ${failed.length === 0 ? 'ok' : 'bad'}`;
}

$('#btn-run-tests').addEventListener('click', () => void runTests());

// 自动测试模式(?autotest=1,供 Playwright 驱动)
if (new URLSearchParams(location.search).has('autotest')) {
  void runTests();
}
