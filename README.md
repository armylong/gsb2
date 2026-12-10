# 档案室借阅凭证单页应用 · 严格 CSP 全链路工程

面向「档案室借阅凭证」单页应用上线前的**极严格内容安全策略（彻底停用内联脚本 / 内联事件 / 内联样式 / 动态求值）**交付的完整 TypeScript 工程，覆盖四条主线：

1. **老旧问题构建**（`legacy/` → `dist/legacy/`）：稳定复现内联脚本、内联事件、`eval/new Function` 动态求值模板、内联样式、无授权动态脚本加载、违规外联六类冲突；
2. **合规重构构建**（`app/` → `dist/app/`）：TypeScript + esbuild 分包，查询 / 排序 / CSV 模板导出 / 异步按需模块 / 打印版式切换在真实浏览器中流畅运行且业务阶段**零 CSP 违规**；
3. **本地严格策略服务 + 违规审计闭环**（`src/server/` + `audit/`）：对所有响应下发无放宽项的 CSP 头，收集浏览器 `report-uri` 上报，JSONL 事件溯源，提供汇总 / 筛选 / 处置流转 / 导出 API 与审计台、CLI；
4. **打包产物合规检查 + 真实浏览器验证**（`tools/check-artifacts.ts`、`e2e/`）：AST 级静态门禁 + Playwright 全链路断言；合规页内置**可控恶意注入演练实验室**，证明注入被 CSP 彻底阻断并产生明确拦截记录。

## 目录结构

```
.
├── shared/                     # 同构核心（Node 服务 / 检查器 / E2E / 前端共用口径）
│   ├── csp-policy.ts           # 严格 CSP 头构造、放宽项断言、报告分类器、探针关联
│   └── vouchers.ts             # 借阅凭证领域类型、24 条确定性数据、查询/排序纯函数
├── legacy/src/                 # 【老旧问题构建源】故意保留全部老旧冲突形态
│   ├── index.html              #   内联 <script> 主引导 + onclick 事件 + <style>/style 属性
│   └── assets/legacy-engine.js #   同源老旧引擎：eval/Function、动态注入、跨源加载、外联、自检
├── app/                        # 【合规重构版】
│   ├── index.html              #   仅引用外部 CSS / 外部 module，零内联执行点
│   ├── tsconfig.json           #   前端严格类型检查
│   └── src/
│       ├── main.ts             #   装配：查询/排序/标签/版式/打印/CSP 徽章/演练委托
│       ├── styles/main.css     #   全部样式 + 标准/紧凑两套 @media print 版式
│       ├── lib/dom.ts          #   安全 DOM 构造（textContent，无 innerHTML）
│       ├── features/table.ts   #   表格渲染与排序状态
│       ├── features/exporter.ts#   按需 chunk：CSV 凭证模板导出（Blob + download）
│       ├── features/stats.ts   #   按需 chunk：统计看板
│       └── security/injection-lab.ts # 按需 chunk：受控恶意注入演练（唯一登记的例外）
├── audit/                      # 违规审计台（独立合规页面 + 外部 JS/CSS）
├── portal/                     # 工程门户（/）
├── shared-assets/favicon.svg
├── src/
│   ├── server/
│   │   ├── server.ts           # HTTP 服务：安全头、静态挂载、CSP 报告、审计 API
│   │   ├── report-store.ts     # JSONL 事件溯源存储 + 分类 + 探针关联 + 处置
│   │   └── static.ts           # 零依赖静态服务（MIME / 穿越防护）
│   └── cli/audit-cli.ts        # 审计闭环 CLI（summary/list/resolve/reopen/export）
├── tools/
│   ├── build-legacy.ts         # 老旧构建 + 六类冲突锚点完整性校验
│   ├── build-web.ts            # esbuild 构建 app/audit + 拷贝静态资源
│   ├── check-artifacts.ts      # 合规检查器（TS AST + HTML/CSS 规则 + 例外/门禁）
│   └── verify-all.ts           # 一键编排：构建→门禁→服务→E2E→证据报告
├── e2e/browser-verify.ts       # Playwright 真实 Chromium 全场景断言
├── test/                       # node:test：策略/分类、查询、检查器、存储
├── config/compliance-check.json# 检查器目标、授权源、规则族、演练例外
└── docs/
    ├── CSP-POLICY.md           # 策略逐条说明与冲突→报告对照
    └── VERIFICATION.md         # 验证矩阵与证据解读
```

## 快速开始

环境要求：Node.js ≥ 20.19（开发机实测 Node 22）、macOS/Linux；真实浏览器验证使用本机 Chrome / Playwright 缓存的 Chromium（脚本会自动探测）。

```bash
npm install

# 1) 构建全部产物（含 app 严格类型检查）
npm run build

# 2) 启动严格 CSP 本地服务（默认 http://127.0.0.1:8080）
npm run serve
# 也可：node build/node/src/server/server.js --port 8080 --data-dir .runtime/audit
```

打开：

| 入口 | 地址 | 说明 |
| --- | --- | --- |
| 工程门户 | http://127.0.0.1:8080/ | 导航 + 实时展示下发的 CSP 头 |
| 合规重构版 | http://127.0.0.1:8080/app/ | 业务全功能 + 注入演练实验室 |
| 老旧冲突版 | http://127.0.0.1:8080/legacy/ | 六类冲突自动复现 + 自检日志 |
| 违规审计台 | http://127.0.0.1:8080/audit/ | 报告筛选 / 处置闭环 / 导出 |

直接核对响应头（**没有任何 unsafe 放宽项**）：

```bash
curl -sI http://127.0.0.1:8080/app/ | grep -i content-security-policy
# content-security-policy: default-src 'none'; script-src 'self'; style-src 'self';
#   img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none';
#   object-src 'none'; form-action 'self'; frame-ancestors 'none';
#   report-uri /csp/report
```

## 一键全链路验证（推荐验收方式）

```bash
npm run verify
```

该命令依次执行：构建（含类型检查）→ 合规门禁检查 → 随机端口启动服务（独立 `.runtime/verify-audit` 数据目录）→
Playwright 驱动真实 Chromium 跑约 50 条断言 → 汇总审计摘要 → 产出：

- `.runtime/verification-report.md`：构建 / 门禁 / E2E 结论与逐条断言；
- `.runtime/verify-result.json`：机器可读结果；
- `.runtime/e2e/e2e-result.json`、`legacy-reports.json`、`app-lab-reports.json`：浏览器上报的原始分类数据；
- `.runtime/e2e/*.png`：老旧版、合规版业务、注入演练、统计看板、审计台、门户截图；
- `.runtime/e2e/downloads/`：真实下载的 CSV 模板。

单独运行各环节：

```bash
npm test            # node:test 单元测试（策略分类 / 查询排序 / 检查器 / 事件存储）
npm run check       # 合规门禁（app+audit+portal 零阻断；legacy 六族必须全部检出）
npm run check:app   # 仅发版门禁：dist/app 必须 PASS（演练 chunk 为例外登记）
npm run check:legacy# 对老旧产物跑检查器（配置模式下验证六族检出覆盖）
npm run e2e         # 对已在 8080 运行的服务跑浏览器验证（先 npm run serve）
npm run audit -- summary                 # 查看审计冲突族汇总
npm run audit -- list --category unsafe-eval
npm run audit -- resolve <id> --note "演练注入，已确认"
npm run audit -- export --format md --out .runtime/audit-report.md
```

> Playwright 浏览器：若 `npm install` 未下载浏览器，E2E 会自动使用
> `~/Library/Caches/ms-playwright/chromium-*` 下的 Chrome for Testing 或系统 Google Chrome；
> 也可用 `PLAYWRIGHT_CHROMIUM_PATH=/path/to/chrome npm run e2e` 指定，或执行 `npx playwright install chromium`。

## 严格 CSP 策略（无放宽项）

```
default-src 'none';
script-src 'self';
style-src 'self';
img-src 'self';
font-src 'self';
connect-src 'self';
base-uri 'none';
object-src 'none';
form-action 'self';
frame-ancestors 'none';
report-uri /csp/report
```

- 不含 `'unsafe-inline'`、`'unsafe-eval'`、`'unsafe-hashes'`，不含通配源与任何外部主机白名单；
- 合规版所需能力全部由同源外部资源 + 标准 API 覆盖：外部 module 脚本、外部 CSS、`dynamic import()` 同源 chunk、
  Blob 下载、`fetch('/api/...')`、CSSOM 宽度（脚本发起的 `element.style` 不受 style-src 限制、不产生报告）、`window.print()`；
- 服务同时下发 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、`Permissions-Policy`。

## 四类需求如何被满足

### 需求 1：严格策略服务 + 老旧构建稳定暴露多类冲突

服务对 `/legacy/` 与所有路由下发同一套严格头并收集报告。老旧页打开后：

- 头部内联 `<script>` 主引导（`window.LEGACY_INLINE_BOOT`）被解析期阻断 → 标记不存在、业务函数全部未定义；
- 四个 `onclick="legacyXxx()"` 按钮由自检引擎程序化点击 + E2E 真实点击 → 内联事件违规；
- `<style>` 块与多个 `style=""` 属性、动态注入的 `<style>` → style-src 违规；
- 同源 `legacy-engine.js` 调用 `eval` / `new Function` → unsafe-eval（blocked-uri=eval）；
- 引擎动态插入 `https://legacy-cdn.example.test/...` 脚本，HTML 中还有跨源 `<script>`/`<link>`/`<img>` → 未授权脚本/资源；
- `fetch('https://telemetry...')`、`new Image().src='https://tracker...'`、`sendBeacon('https://beacon...')` → connect/img 违规外联。

每条冲突都有浏览器原始报告入库；页面 `#legacy-conflict-log` 与 `securitypolicyviolation` 事件输出可见证据。

### 需求 2：合规重构版全业务在真实浏览器零违规

`npm run verify` 的 E2E 在**运行演练之前**完成：关键词查询（沈砚秋→1 条）、重置（24 条）、状态过滤（逾期 4 条）、
日期排序升降序（首条 2026-08-05 / 2026-10-22）、CSV 导出真实下载并校验 BOM/表头/数据、
统计看板动态 chunk 渲染 4 卡、紧凑版式切换 + `window.print` 调用；随后断言 `/app/` 文档在业务阶段
**CSP 报告数为 0、控制台无 CSP 报错**。

### 需求 3：打包产物合规检查能力

`tools/check-artifacts.ts` 具备：

- **HTML**：无 `src` 的内联 `<script>`（并递归 AST 检查其内联脚本体）、`on*=` 事件属性、`style=` 属性、`<style>` 块、`javascript:` URI；
- **JS（TypeScript 编译器 AST，非正则）**：`eval()`、`new Function/Function()`、字符串首参 `setTimeout/setInterval`，
  并附带 `createElement('script')`、`innerHTML` 赋值、`document.write`、动态 `import()` 与字符串中的跨源 URL；
- **CSS**：`url()` / `@import` 跨源引用、`expression()` 残留；
- **资源授权**：所有 http(s)/协议相对/data/blob 引用与 `config/compliance-check.json` 的 `authorizedExternalHosts` 比对；
- **门禁语义**：合规目标 `expectClean`（阻断项必须为 0）；老旧目标 `expectRuleGroups`（六族必须全部被检出，防止检查器自身退化）；
  支持带理由的文件/规则级例外（仅 `app` 的 `chunks/injection-lab.js`，即需求 4 的演练模块），例外项仍在报告中列示为 APPROVED。
- 输出文本 / JSON，并写 `.runtime/check/gate-report.json`；`npm run check` 即发版前自动门禁。

### 需求 4：可控恶意注入入口与明确拦截记录

合规版页面底部「🛡️ 安全演练实验室」提供 8 个受控动作 + 「执行全部演练」，演练逻辑位于**按需加载的独立 chunk**
`chunks/injection-lab.js`（检查器中唯一登记、带理由的例外）。E2E 一键执行后断言：

- 服务端 `/app/` 报告六类冲突族全部出现（分类器结合演练探针做场景关联，内联事件与内联脚本可区分）；
- `window.__LAB_INLINE_SCRIPT_PWNED__ / __LAB_HANDLER_PWNED__ / __LAB_EVAL_PWNED__ / __LAB_FN_PWNED__` 全部为 `undefined`；
- 演练日志与浏览器控制台均出现明确 CSP 拦截信息；截图 `.runtime/e2e/app-injection-lab.png`。

## 审计闭环

```
浏览器 CSP 拦截 ──POST /csp/report──▶ ReportStore（events.jsonl 事件流）
页面演练动作   ──POST /api/probe────▶ 探针事件（同文档 + 15s 窗口关联）
                                          │
              GET /api/csp-reports(summary) ──▶ 审计台 /audit/（筛选/自动刷新）
              PATCH /api/csp-reports/:id/status ──▶ open/resolved 状态事件
              npm run audit -- resolve <id>      ──▶ CLI 等价处置
              GET /api/csp-reports/export?format=md ──▶ Markdown 复核报告
```

默认数据目录 `.runtime/audit/`（`npm run serve` / 审计台手动演示）；`npm run verify` 使用隔离的 `.runtime/verify-audit/`。
删除 `.runtime/` 即可重置全部审计数据与证据。

## 技术栈与设计取舍

- **零运行时第三方依赖**：服务、存储、CLI、检查器均只用 Node 内置模块 + TypeScript 编译器 API；
  开发依赖仅 `typescript`、`@types/node`、`esbuild`、`playwright`。
- **双编译域**：`tsconfig.node.json` 把 `shared/ src/ tools/ e2e/ test/` 编译到 `build/node/`（NodeNext ESM）；
  `app/tsconfig.json` 对前端做严格类型检查；esbuild 负责浏览器打包与代码分割。
- **确定性**：24 条模拟凭证数据固定；E2E 用独立审计目录与随机端口；断言基于真实下载、真实 DOM、真实 CSP 报告，而非 mock。
- **安全本身**：服务仅绑定 `127.0.0.1`；静态服务做路径穿越防护；请求体大小限制；所有动态文本经 `textContent`。

## 常见问题

- **浏览器里 /app/ 仍有 CSP 报告？** 正常业务阶段应为 0；只有点击演练实验室后才会产生 `/app/` 报告。
  可在审计台按文档 `/app/` 与时间区分。
- **`npm run e2e` 报连接失败？** 先在另一个终端执行 `npm run serve`（默认 8080），或直接用 `npm run verify`（自动起停服务）。
- **想复现给评审看？** 开两个终端：`npm run serve`，浏览器分别打开 `/legacy/`（等 5 秒看自检日志）、`/app/`（操作业务后拉到底部点「执行全部演练」），再开 `/audit/` 看报告与处置。
- **检查器在 CI 怎么用？** `npm run build && npm run check:app`（退出码 0 即合规）；`npm run check` 同时验证老旧夹具被检出。

更多细节见 [`docs/CSP-POLICY.md`](docs/CSP-POLICY.md) 与 [`docs/VERIFICATION.md`](docs/VERIFICATION.md)。
