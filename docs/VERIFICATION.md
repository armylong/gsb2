# 验证矩阵与证据解读

本工程的验收不依赖主观判断，而是三层自动化证据：

1. **静态门禁**：`tools/check-artifacts.ts` 对打包产物做 AST/规则扫描（`npm run check`）；
2. **单元测试**：`node:test` 覆盖策略构造、分类器、查询排序、检查器规则、审计事件存储（`npm test`，21 个用例）；
3. **真实浏览器 E2E**：Playwright 驱动 Chromium（自动探测 Playwright 缓存的 Chrome for Testing / 系统 Google Chrome），
   对运行中的严格 CSP 服务执行 43 条断言（`npm run verify` 一键编排，或 `npm run serve` 后 `npm run e2e`）。

## 一键验证

```bash
npm install
npm run verify
```

`verify-all` 会：清空 `.runtime/verify-audit` 与 `.runtime/e2e` → `npm run build`
（`build:node` + `app` 严格类型检查 + 老旧构建锚点校验 + esbuild 打包）→ 合规门禁
（app/audit/portal 零阻断、legacy 六族全检出）→ 在随机空闲端口启动服务（隔离审计目录）→
运行 E2E → 拉取审计汇总 → 写 `.runtime/verification-report.md` 与 `.runtime/verify-result.json` → 关闭服务。
任一步失败退出码非 0。

标准手工路径（与评审演示一致）：

```bash
npm run build
npm run serve        # 终端 A：http://127.0.0.1:8080，数据目录 .runtime/audit
npm run e2e          # 终端 B：对 8080 跑同一套浏览器断言
```

## E2E 断言矩阵（43 条，全部通过）

### 服务与策略（2）

- `/app/` 响应头含 `script-src 'self'`、`style-src 'self'` 且不含 `unsafe-inline/unsafe-eval/通配 *`；
- `/legacy/` 与 `/app/` 下发完全相同的 CSP 头。

### 老旧冲突版 `/legacy/`（11）

- 内联引导块被阻断：`window.LEGACY_INLINE_BOOT === undefined`；
- 同源外部引擎存活：`window.__LEGACY_ENGINE_RAN__ === true`（证明被拦的是内联执行点而非整站脚本）；
- 在搜索框填入不存在关键词并点击「查询」，表格行数不变 → 内联查询瘫痪；
- 审计库中 `/legacy/` 文档六类冲突族各至少 1 条：
  `inline-script`、`inline-event-handler`、`unsafe-eval`、`inline-style`、
  `unauthorized-script`、`unauthorized-connection`；
- CSP 报告总数 ≥ 8；浏览器控制台收集到 ≥ 3 条 CSP 拦截日志。

页面侧证据：`#legacy-conflict-log` 输出 eval 被拒的 `EvalError` 原文、每条
`securitypolicyviolation` 事件的指令/blockedURI/源码位置、动态脚本 error 回调、外联 fetch 失败等；
截图 `.runtime/e2e/legacy-conflicts.png` 可见整页因内联样式被拦而失去样式、跨源 logo 裂图。

### 合规版业务全链路（16，且业务阶段零违规）

- 首屏渲染 24 条凭证；CSP 徽章显示「严格 CSP 生效中」；
- 查询「沈砚秋」→ 精确 1 条 `JY-2026-0101`；重置 → 24 条；
- 状态筛选「逾期」→ 4 条且徽章均为「逾期」；
- 点击「借阅日期」表头升序：首条 `2026-08-05`；再点降序：首条 `2026-10-22`；
- 点击「导出凭证模板（CSV）」：捕获真实 `download` 事件，文件名为 `.csv`，
  内容含 `凭证号` 表头、`JY-2026` 数据与 UTF-8 BOM（`0xFEFF`）；
  网络请求中存在 `chunks/exporter`（动态 import 按需加载）；
- 切换「统计看板」：等待 `[data-testid=stats-cards]`，4 张卡片且总量为 24，
  网络存在 `chunks/stats`，`window['stats-chunk-loaded'] === true`；
- 切换「紧凑归档版式」：`body[data-print-layout=compact]` 且按钮 `aria-pressed=true`；
  点击打印按钮后桩接的 `window.print` 被调用 1 次（打印样式由外部 CSS `@media print` 控制）；
- **关键安全断言**：在运行注入演练之前，`/app/` 文档 CSP 报告数为 0，
  浏览器控制台无任何 CSP 报错。

### 注入演练实验室（9）

- 点击「执行全部演练」并等待 `window.__LAB_RUN_ALL_DONE__`；
- `/app/` 文档六类冲突族报告全部出现（与老旧版同一套分类口径）；
- 四个恶意标记 `__LAB_INLINE_SCRIPT_PWNED__ / __LAB_HANDLER_PWNED__ /
  __LAB_EVAL_PWNED__ / __LAB_FN_PWNED__` 全部为 `undefined`（载荷从未执行）；
- 演练日志包含明确拦截措辞（「CSP 拦截 / 被浏览器拒绝 / 已被 CSP」）与完成标记；
- 控制台 CSP 拦截错误 ≥ 4；截图 `.runtime/e2e/app-injection-lab.png`。

### 审计台闭环（4）

- `/audit/` 表格渲染 ≥ 8 行；汇总 API `total ≥ 14`；
- 冲突族筛选 `unsafe-eval` 后所有行徽章为「动态求值」；
- 对第一条待处置记录点击「标记已处置」→ `PATCH /api/csp-reports/:id/status` 成功，
  汇总 `resolved ≥ 1` 且该记录状态持久化为 `resolved`。

### 门户（1）

- `/` 首页脚本从 `/api/csp/policy` 回显完整严格策略，文本含 `script-src 'self'` 且不含 `unsafe`。

## 证据文件

| 文件 | 内容 |
| --- | --- |
| `.runtime/verification-report.md` | 最近一次 `npm run verify` 的人读报告与逐条断言 |
| `.runtime/verify-result.json` | 构建/门禁/E2E 机器可读结论与审计汇总 |
| `.runtime/e2e/e2e-result.json` | 43 条断言明细、全量冲突族计数、截图清单 |
| `.runtime/e2e/legacy-reports.json` | 老旧版全部 CSP 报告（含原始 `csp-report` 字段与分类） |
| `.runtime/e2e/app-lab-reports.json` | 合规页演练阶段全部 CSP 报告 |
| `.runtime/e2e/*.png` | legacy / app 业务 / app 演练 / stats / audit / portal 截图 |
| `.runtime/e2e/downloads/*.csv` | E2E 真实下载的凭证模板 |
| `.runtime/check/gate-report.json` | 静态门禁逐目标、逐发现、例外与覆盖结论 |
| `.runtime/audit/events.jsonl` | 默认服务的审计事件流（report/probe/status） |
| `.runtime/verify-audit/events.jsonl` | `npm run verify` 隔离运行的事件流 |

`.runtime/` 已在 `.gitignore` 中，属于运行期证据；删除后重新运行命令即可再生。

## 检查器门禁语义

- `npm run check:app`：`dist/app` 必须 `expectClean`——阻断项为 0。
  唯一例外是 `assets/chunks/injection-lab.js`（需求 4 的受控演练模块），
  仅对 `js-eval-call / js-function-ctor / js-timer-string-eval /
  js-dynamic-script-create / js-html-sink / js-unauthorized-url` 登记带理由的批准，
  例外项在报告中仍以 `APPROVED` 列出；业务主包与其他 chunk 零例外。
- `npm run check`（`--target all`）：额外要求 `dist/legacy` 的六个规则族全部被检出
  （`expectRuleGroups` 覆盖校验），防止检查器自身退化。
- 临时扫描任意目录：`node build/node/tools/check-artifacts.js --root dist/legacy`
  （发现 error 级问题时退出码 1）。

## 已知边界

- CSP `report-uri` 在 Chrome 中受支持；本工程使用的 Chromium 版本为 Playwright 缓存的
  Chrome for Testing 1255 与系统 Google Chrome，均实测通过。
- 演练使用的攻击域名（`*.example.test` / `*.lab.example.test`）为 RFC 2606 保留测试域，
  且 CSP 在网络请求发出前拦截，不会产生真实外联。
- 审计存储为本地 JSONL 事件流，面向本任务的单机演示与闭环验证；
  如需多实例/持久数据库，`ReportStore` 的接口可替换为数据库实现而不改 API 契约。
