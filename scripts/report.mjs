/*
 * report.mjs —— 把浏览器检查结果渲染为：
 *   reports/resource-report.json   机器可读全量数据
 *   reports/resource-report.md     人读报告（每条请求：完整地址 / 功能归属 / 状态 / 是否通过）
 *   reports/broken-diagnosis.md    故意损坏样例的故障访问路径诊断
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function escCell(value) {
  return String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
}

function verdictIcon(row) {
  if (row.pass) return '✅ 通过';
  if (row.benignAbort || (!row.pass && row.effectivePass)) {
    return '⚠️ 重复请求被浏览器中止（同名资源另有 2xx 记录，资源可达）';
  }
  if (row.status != null) return `❌ ${row.status}`;
  return `❌ ${row.failureText || '失败'}`;
}

function scenarioStatusLabel(status) {
  return {
    pass: '✅ 通过',
    fail: '❌ 失败',
    diagnosed: '🔎 已定位（预期损坏被检出）',
    error: '💥 检查异常'
  }[status] || status;
}

function targetVerdictLabel(t) {
  if (t.verdict === 'pass') return '✅ 全部通过';
  if (t.verdict === 'diagnosed') return '🔎 损坏已按预期定位';
  if (t.verdict === 'error') return '💥 目标不可达/检查异常';
  return '❌ 存在问题';
}

function renderRequestTable(rows) {
  if (rows.length === 0) return '_（该场景没有捕获到网络请求）_';
  const head =
    '| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |\n' +
    '|---:|---|---|---|---|---|---|---|---|\n';
  const body = rows
    .map((r) => {
      const status = r.status == null ? '—' : String(r.status) + (r.fromCache ? ' (缓存)' : '');
      const prefix = r.prefixOk ? '✔' : '✘ 不符';
      const role = r.probed ? `${r.role}｜检查器对照探活` : r.role;
      return `| ${r.seq} | ${r.method} | \`${escCell(r.url)}\` | ${escCell(r.feature)} | ${escCell(role)} | ${escCell(r.resourceType)} | ${status} | ${prefix} | ${verdictIcon(r)} |`;
    })
    .join('\n');
  return head + body;
}

function renderTargetSection(t) {
  const lines = [];
  lines.push(`## 目标 ${t.id} · ${t.label}`);
  lines.push('');
  lines.push(`- 挂载类型：${t.kind === 'broken' ? '故意损坏样例' : '好版本'}`);
  lines.push(`- 服务源：\`${t.origin}\``);
  lines.push(`- 挂载前缀（构建 base）：\`${t.base}\``);
  lines.push(`- 入口地址：\`${t.homeUrl}\``);
  lines.push(`- 目标结论：**${targetVerdictLabel(t)}**`);
  if (t.fatalError) lines.push(`- 💥 致命错误：${escCell(t.fatalError)}`);
  lines.push('');

  // 关键资源校对清单（好版本）
  if (Array.isArray(t.resourceChecks) && t.resourceChecks.length) {
    lines.push('### 按需资源校对清单（脚本 / 样式 / 辅助数据 / 深链接入口）');
    lines.push('');
    lines.push('| 资源 | 校对结果 | 首次通过的场景 | 实际完整地址 | 状态 |');
    lines.push('|---|---|---|---|---:|');
    for (const c of t.resourceChecks) {
      lines.push(
        `| ${escCell(c.label)} | ${c.found ? '✅ 已找到且通过' : '❌ 缺失/未通过'} | ${escCell(c.scenario || '—')} | \`${escCell(c.url || '—')}\` | ${c.status ?? '—'} |`
      );
    }
    lines.push('');
  }

  // 场景总览
  lines.push('### 场景结果总览');
  lines.push('');
  lines.push('| 场景 | 结论 | 断言通过 | 捕获请求 | 截图 |');
  lines.push('|---|---|---:|---:|---|');
  for (const s of t.scenarios) {
    const reqCount = t.rows.filter((r) => r.scenario === s.id).length;
    lines.push(
      `| ${s.id} · ${escCell(s.title)} | ${scenarioStatusLabel(s.status)} | ${s.assertions.filter((a) => a.pass).length}/${s.assertions.length} | ${reqCount} | ${s.screenshot ? `[截图](${s.screenshot})` : '—'} |`
    );
  }
  lines.push('');

  // 每个场景的断言与请求明细
  for (const s of t.scenarios) {
    lines.push(`### 场景 ${s.id}：${s.title}`);
    lines.push('');
    lines.push(`结论：${scenarioStatusLabel(s.status)}`);
    if (s.error) lines.push(`\n> 场景执行异常：${escCell(s.error)}`);
    if (s.assertions.length) {
      lines.push('');
      lines.push('断言：');
      for (const a of s.assertions) {
        lines.push(`- ${a.pass ? '✅' : '❌'} **${escCell(a.name)}**${a.detail ? ` — ${escCell(a.detail)}` : ''}`);
      }
    }
    if (s.screenshot) {
      lines.push('');
      lines.push(`![${s.id} 截图](${s.screenshot})`);
    }
    const rows = t.rows.filter((r) => r.scenario === s.id);
    lines.push('');
    lines.push('请求明细（完整地址 / 功能归属 / 是否通过）：');
    lines.push('');
    lines.push(renderRequestTable(rows));
    lines.push('');
  }

  if (t.consoleErrors?.length) {
    lines.push('### 浏览器控制台错误');
    lines.push('');
    for (const c of t.consoleErrors.slice(0, 30)) lines.push(`- [${c.scenario}] ${escCell(c.text)}`);
    lines.push('');
  }
  if (t.pageErrors?.length) {
    lines.push('### 页面未捕获异常');
    lines.push('');
    for (const e of t.pageErrors.slice(0, 30)) lines.push(`- [${e.scenario}] ${escCell(e.text)}`);
    lines.push('');
  }
  return lines.join('\n');
}

function renderMarkdown(report) {
  const { meta, targets } = report;
  const allRows = targets.flatMap((t) => t.rows);
  const badRows = allRows.filter((r) => !r.effectivePass);
  const goodTargets = targets.filter((t) => t.kind === 'good');
  const brokenTargets = targets.filter((t) => t.kind === 'broken');
  const goodOk = goodTargets.every((t) => t.verdict === 'pass');
  const brokenOk = brokenTargets.every((t) => t.verdict === 'diagnosed');

  const lines = [];
  lines.push('# 植物志静态站 · 按需资源真实浏览器检查报告');
  lines.push('');
  lines.push('> 本报告由 `scripts/check.mjs` 驱动 **真实 Chromium** 执行首次访问、深链接刷新与功能交互后生成。');
  lines.push('> 每条网络请求均记录**完整地址、归属功能、资源角色、HTTP 状态与是否通过**。');
  lines.push('');
  lines.push('## 1. 检查元信息');
  lines.push('');
  lines.push('| 项 | 值 |');
  lines.push('|---|---|');
  lines.push(`| 生成时间 | ${meta.generatedAtLocal}（${meta.generatedAtIso}） |`);
  lines.push(`| 运行环境 | Node ${meta.node} |`);
  lines.push(`| 浏览器 | ${meta.browserVersion || 'Playwright Chromium'} |`);
  lines.push(`| 检查命令 | \`${meta.command}\` |`);
  lines.push(`| 报告口径 | 场景数 ${targets.reduce((n, t) => n + t.scenarios.length, 0)}；请求记录 ${allRows.length} 条；未通过请求 ${badRows.length} 条 |`);
  lines.push(`| 总体结论 | ${goodOk && brokenOk ? '✅ 好版本两种挂载全部通过；损坏样例的错误路径已被精确定位（详见 broken-diagnosis.md）' : '❌ 存在未达标项，请查看下文'}`);
  lines.push('');

  lines.push('## 2. 目标总览');
  lines.push('');
  lines.push('| 目标 | 挂载位置 | 入口 | 场景结论 | 请求数 | 未通过请求 | 目标结论 |');
  lines.push('|---|---|---|---|---:|---:|---|');
  for (const t of targets) {
    const statusShort = { pass: '通过', fail: '失败', diagnosed: '已定位', error: '异常' };
    const scenarioSummary = t.scenarios
      .map((s) => `${s.id}:${statusShort[s.status] || s.status}`)
      .join('；');
    const bad = t.rows.filter((r) => !r.effectivePass).length;
    lines.push(
      `| ${t.id} | \`${t.base}\` | \`${t.homeUrl}\` | ${scenarioSummary} | ${t.rows.length} | ${bad} | ${targetVerdictLabel(t)} |`
    );
  }
  lines.push('');
  lines.push('**通过判定口径**：请求成功（HTTP 2xx/3xx 或缓存命中）**且**其 URL 路径以该目标的构建挂载前缀 `base` 开头。');
  lines.push('子目录挂载下，任何落到源根路径（缺少 `/flora/`、`/archive/flora/` 前缀）的请求都会被标为 ❌，即使服务器上恰好存在同名资源。');
  lines.push('浏览器对同一 URL 的重复图片请求做合并时可能产生 `net::ERR_ABORTED` 记录；若同名 URL 在本目标内另有 2xx 且前缀正确的请求，该行标为 ⚠️ 重复中止（不计为失败），但仍完整保留在明细表中。');
  lines.push('');

  lines.push('## 3. 损坏样例诊断摘要');
  lines.push('');
  const diagTarget = brokenTargets[0];
  if (diagTarget?.diagnosis?.length) {
    lines.push(`完整证据链见 [\`broken-diagnosis.md\`](./broken-diagnosis.md)。共定位 ${diagTarget.diagnosis.length} 条错误访问路径：`);
    lines.push('');
    for (const d of diagTarget.diagnosis) {
      lines.push(`- **${d.featureLabel}**：${d.entryUrl} → 点击「${d.action}」→ 请求 \`${d.attemptedFullUrl}\` → ${d.actualStatus == null ? '请求失败' : `HTTP ${d.actualStatus}`}；正确地址应为 \`${d.expectedFullUrl}\`（对照探活 ${d.probeStatus}）。`);
    }
  } else {
    lines.push('_损坏样例未产生预期诊断（可能服务器未启动或故障未复现）。_');
  }
  lines.push('');

  lines.push('## 4. 分目标请求明细');
  lines.push('');
  for (const t of targets) {
    lines.push(renderTargetSection(t));
    lines.push('---');
    lines.push('');
  }

  lines.push('## 5. 复现方式');
  lines.push('');
  lines.push('```bash');
  lines.push('npm install        # 安装 Playwright（浏览器使用本机已缓存的 Chromium）');
  lines.push('npm run verify     # 构建 root/sub 两种产物 + 生成损坏样例 + 启动三个挂载服务 + 跑浏览器检查 + 生成报告');
  lines.push('# 或分步：');
  lines.push('npm run build');
  lines.push('npm run make:broken');
  lines.push('npm run serve:all  # 另开终端，可手动浏览三个样例地址');
  lines.push('npm run check      # 对已运行的 8788/8789/8790 三个服务执行检查');
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

function renderDiagnosis(report) {
  const broken = report.targets.find((t) => t.kind === 'broken');
  if (!broken) return null;
  const injectionPath = path.join(ROOT, 'samples', 'broken-release', 'FAULT-INJECTION.json');
  let injection = null;
  if (fs.existsSync(injectionPath)) {
    try { injection = JSON.parse(fs.readFileSync(injectionPath, 'utf8')); } catch { /* ignore */ }
  }

  const lines = [];
  lines.push('# 故意损坏发布样例 · 故障访问路径诊断');
  lines.push('');
  lines.push(`生成时间：${report.meta.generatedAtLocal}`);
  lines.push('');
  lines.push('## 结论');
  lines.push('');
  lines.push(
    `损坏样例 \`samples/broken-release/\` 本意模拟「档案网站一层子目录」部署，挂载前缀为 ` +
    `\`${broken.base}\`。其首页与分类深链接的首屏资源（HTML、base.css、app.js、分类插图）全部使用带前缀的地址，` +
    `因此**首页看起来正常**；但分类页按需加载器把图解/测量脚本写成了**站点根绝对路径**，` +
    `点击功能时浏览器请求越过挂载前缀，被仅挂载子目录的服务器以 404 拒绝，按需模块加载失败。`
  );
  lines.push('');

  if (injection?.mutations?.length) {
    lines.push('## 注入的故障（构建后人工/脚本注入记录）');
    lines.push('');
    lines.push(`注入文件：\`${injection.injectedFile}\`；预期挂载：\`${injection.intendedMount}\``);
    lines.push('');
    lines.push('| 功能 | 改动前（正确） | 改动后（损坏） | 错误请求路径 | 正确请求路径 |');
    lines.push('|---|---|---|---|---|');
    for (const m of injection.mutations) {
      lines.push(
        `| ${m.feature} | \`${escCell(m.codeBefore)}\` | \`${escCell(m.codeAfter)}\` | \`${m.wrongRequestPath}\` | \`${m.correctRequestPath}\` |`
      );
    }
    lines.push('');
  }

  lines.push('## 浏览器实测证据链（检查器自动采集）');
  lines.push('');
  for (const d of broken.diagnosis || []) {
    lines.push(`### ${d.featureLabel}（场景 ${d.scenarioId}）`);
    lines.push('');
    lines.push('访问路径链：');
    lines.push('');
    d.chain.forEach((step, i) => lines.push(`${i + 1}. ${step}`));
    lines.push('');
    lines.push('| 关键请求 | 完整地址 | 结果 |');
    lines.push('|---|---|---|');
    lines.push(`| 错误的按需脚本请求 | \`${d.attemptedFullUrl}\` | ${d.actualStatus == null ? `请求失败：${d.failureText || ''}` : `HTTP ${d.actualStatus}${d.actualStatus >= 400 ? '（未找到文件）' : ''}`} |`);
    lines.push(`| 检查器对照探活（正确前缀） | \`${d.expectedFullUrl}\` | HTTP ${d.probeStatus} |`);
    lines.push('');
    if (d.consoleEvidence?.length) {
      lines.push('控制台证据：');
      for (const c of d.consoleEvidence) lines.push(`- \`${escCell(c)}\``);
      lines.push('');
    }
    lines.push(`截图：[${d.screenshot || '—'}](${d.screenshot || ''})`);
    lines.push('');
  }

  lines.push('## 修复约定（好版本如何避免）');
  lines.push('');
  lines.push('1. 构建时用 `--base=/` 或 `--base=/flora/`（任意一层子目录均可）生成所有 HTML 前缀与 `window.FLORA_BASE`。');
  lines.push('2. 所有按需资源——动态 `import()` 的脚本、注入的 CSS、`fetch` 的 JSON、`<img>` 例图——统一经 `src/assets/js/base.js` 的 `asset("assets/...")` 解析，禁止硬编码 `"/assets/..."`。');
  lines.push('3. 模块间相对导入（如 `./base.js`、`./diagram-render.js`）天然随模块 URL 走，子目录安全。');
  lines.push('4. 交付前运行 `npm run verify`：好版本在根与子目录两种挂载下，首次访问、深链接刷新、图解/测量交互必须全部 ✅；损坏样例应被报告明确指出错误路径。');
  lines.push('');
  return lines.join('\n');
}

export function writeReports(report, reportDir) {
  fs.mkdirSync(reportDir, { recursive: true });
  const jsonPath = path.join(reportDir, 'resource-report.json');
  const mdPath = path.join(reportDir, 'resource-report.md');
  const diagPath = path.join(reportDir, 'broken-diagnosis.md');
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.writeFileSync(mdPath, renderMarkdown(report), 'utf8');
  const diag = renderDiagnosis(report);
  if (diag) fs.writeFileSync(diagPath, diag, 'utf8');
  return { jsonPath, mdPath, diagPath: diag ? diagPath : null };
}
