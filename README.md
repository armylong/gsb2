# 医疗器械售后文档前端 · Vite 多场景源码/配置泄漏故障对照工程

一套**全本地、可复现、可验收**的 TypeScript + Vite 故障对照实验室：

- 用**同一份**医疗器械售后文档站业务源码，构建 **6 个生产场景**（5 个典型泄漏事故 + 1 个严格合规基线），每个版本功能一致并内置 3 个可控报错触发点；
- 提供泄漏审计器，同时从**产物静态文件**与**本机真实 Chrome 网络流量（CDP）**两条证据链精准识别映射暴露、目录/绝对路径泄漏、依赖残留、密钥误打包，并**定位到具体配置行根因**，存在中危及以上风险时 CLI 返回退出码 `1`；
- 提供本地 HTML 审计报告与交互式看板；
- 合规版浏览器侧零映射引用 / 零源码片段 / 零密钥，配合**离线单独保管的内部 source map**，可把浏览器捕获的压缩堆栈**逐帧 100% 还原**到原始 TS 文件、行、列（端到端断言已通过）。

> 本工程为安全教学/对照演练用途。所有密钥均为明确标注的**伪造值**（`sk-med-live-...`、`AKIA7Q2X...` 等），不对应任何真实系统；所有企业/设备/文档名称均为虚构。

---

## 1. 六场景对照矩阵

| # | 场景 id | 事故类型 | 关键配置/手法 | 产物特征 | 审计命中（静态 + 真实流量） | 预期巡检 |
|---|---------|---------|--------------|---------|------------------------------|---------|
| 01 | `01-public-map` | 公开映射暴露 | `build.sourcemap: true` | `assets/index-*.js.map` 同目录发布，JS 末尾 `//# sourceMappingURL=...` | `SM_MAP_FILE_PUBLIC` / `SM_REFERENCE_COMMENT` / `SM_SOURCES_CONTENT` / `SM_SOURCE_TREE_EXPOSED` / `NET_MAP_FETCHED` | ❌ fail (exit 1) |
| 02 | `02-inline-map` | 内联编码映射暴露 | `sourcemap: 'inline'` | JS 末尾 `data:application/json;charset=utf-8;base64,...`，解码即全量 TS | `SM_INLINE_DATA_URI` / `SM_SOURCES_CONTENT` / `SM_SOURCE_TREE_EXPOSED` / `NET_BODY_LEAK` | ❌ fail |
| 03 | `03-header-map` | 响应头隐式指向映射 | `sourcemap: true` + 插件剥除 JS 注释 + 服务器下发 `SourceMap`/`X-SourceMap` 头 | JS 无引用注释，但 `.map` 仍在目录；响应头泄露地址 | `NET_SOURCE_MAP_HEADER` / `NET_MAP_FETCHED` / `SM_MAP_FILE_PUBLIC` 等 | ❌ fail |
| 04 | `04-dep-residual` | 依赖残留 + 本机绝对路径 | 业务不产 map；插件把遗留包 `@med/legacy-widget` 的 `dist`（含 map）拷入 `assets/vendor/` | 残留 `legacy-widget.js.map` 的 `sources` 为 `/Users/<用户>/.../src/widget.ts` 且含 `sourcesContent` | `SM_DEPENDENCY_MAP_RESIDUAL` / `SM_ABSOLUTE_PATH` / `SM_MAP_FILE_PUBLIC` / 网络拉取残留 map 同证 | ❌ fail |
| 05 | `05-env-leak` | 敏感环境变量误打包 | `.env` 中 4 个 `VITE_*KEY/SECRET/TOKEN` 变量，被 Vite 静态替换进 JS | 包内明文存在伪造 API Key / 签名密钥 / 内部令牌 / AWS AccessKey | `SECRET_BUNDLED`（4 条，精确关联 `.env:4–7`）/ `NET_BODY_LEAK` | ❌ fail |
| 06 | `06-compliant` | 严格隔离的生产合规版 | `sourcemap: 'hidden'`；postbuild 把 map 移出 `dist` 到 `internal-maps/`；`.env` 无密钥；服务器 strict 安全头 | `dist` 无 `.map`、JS 无任何映射指令、无密钥；map 离线归档 + manifest | `COMPLIANT_CLEAN`（仅信息项）；网络侧零 map/零头/零泄漏 | ✅ pass (exit 0) |

六个场景的业务页面完全相同（首页、文档库/详情、保修查询、故障诊断与演练面板、场景合规页），差异只在构建配置、环境变量与服务器响应策略。

---

## 2. 环境要求

- Node.js ≥ 20（开发机实测 **Node v22.23.5**，使用其内置 `fetch` 与 `WebSocket`，CDP 客户端零第三方浏览器依赖）
- 本机安装 **Google Chrome / Chromium**（实测 Chrome **158.0.8127.108**）；也可用环境变量 `CHROME_BIN=/path/to/chrome` 指定，或自动发现 Playwright 缓存的 Chromium
- npm（联网安装一次依赖；之后所有构建/审计/看板/还原均**离线运行**）

```bash
npm install
```

---

## 3. 一键复现（推荐顺序）

```bash
# 1) 构建第三方遗留包 + 六个场景（自动生成各场景 .env、构建、隔离 06 映射）
npm run build:all

# 2) 全量巡检：静态产物 + 真实 Chrome 网络流量（约 20–40 秒）
#    五個事故场景会使退出码=1，这正是审计器“存在任意风险即失败”的设计
npm run audit

# 3) 合规版堆栈 100% 还原端到端校验（启动 Chrome 点击三个触发按钮并逐行列比对）
npm run verify:stack

# 4) 覆盖矩阵自检（六类泄漏规则 × 六场景 + 堆栈报告）
npm run check:coverage:report

# 5) 打开本地审计看板（默认静态巡检，可切换 live/all，内含堆栈校验按钮）
npm run dashboard        # http://127.0.0.1:4180
```

其他常用命令：

```bash
npm run audit:static                          # 仅静态产物扫描（CI 快速门禁，秒级）
npm run audit:live                            # 仅真实浏览器流量审计
npx tsx audit/cli.ts --scenario 06-compliant --mode static   # 合规门禁：退出码 0
npx tsx audit/cli.ts --scenario 01-public-map --json        # 机器可读 JSON
npm run restore                               # 用离线内部 map 还原样例压缩堆栈
npx tsx tools/restore-stack.ts --stack <堆栈文件> --snippet  # 还原任意堆栈并打印源码上下文
npm run serve:06                              # 单独托管合规版（strict 头，map 404）
npx tsx tools/serve-dist.ts --scenario 03-header-map         # 托管场景 03（带 SourceMap 头）
npm run typecheck                             # 全仓 TS 严格类型检查
```

> 注意：对**全部六个场景**运行 `npm run audit` 的退出码是 `1`（因为 5 个对照事故场景按设计必须被揪出）。CI 合规门禁应只审 `06-compliant`（退出码 `0`），或使用 `reports/coverage-check.json` 做矩阵验收。

---

## 4. 目录结构

```
repo/
├── index.html                     # 共享应用入口
├── package.json / tsconfig.json
├── src/                           # 六个场景共用的业务源码（TS）
│   ├── main.ts                    # 外壳/哈希路由/window.__medAftersales 自动化 API
│   ├── types.ts / env.d.ts
│   ├── config/runtime.ts          # import.meta.env 注入与密钥脱敏展示
│   ├── config/scenario-meta.ts    # 当前构建场景徽章与泄漏画像文案
│   ├── data/documents.ts          # 虚构医疗器械文档/公告/故障码 + 畸形文档
│   ├── observability/error-capture.ts  # window.error / unhandledrejection 捕获
│   ├── features/
│   │   ├── docs/doc-renderer.ts   # 触发点② @audit-expect: render-throw
│   │   ├── diagnosis/diagnose.ts  # 触发点① @audit-expect: diagnose-throw
│   │   ├── diagnosis/report-loader.ts # 触发点③ @audit-expect: async-report-throw
│   │   └── warranty/serial.ts     # 引用遗留第三方组件
│   ├── ui/                        # 页面、组件、故障演练堆栈面板、样式
│   └── styles/main.css
├── scenarios/
│   ├── registry.ts                # ★ 六场景唯一事实源（元数据/环境变量/端口/预期规则/锚点）
│   ├── shared/plugins.ts          # 剥注释插件(03)、残留拷贝插件(04)、产物清单
│   └── 01-public-map/vite.config.ts … 06-compliant/vite.config.ts  # 各场景真实配置（根因证据）
│       └── .env                   # 由 build-all 按 registry 生成（.gitignore 忽略）
├── packages/legacy-med-widget/   # 模拟残留的第三方旧依赖（TS 源码 + esbuild 构建脚本）
│   ├── src/widget.ts
│   └── scripts/build.mjs          # 构建 map 并把 sources 改写为构建机绝对路径
├── audit/                         # ★ 泄漏审计工具（TS）
│   ├── cli.ts                     # 命令行巡检入口（退出码/JSON/报告落盘）
│   ├── dashboard.ts               # 本地看板 HTTP 服务（4180）
│   ├── report-view.ts             # 自包含 HTML 报告/看板组装
│   ├── web/report.css, report.js  # 报告前端（原生 JS，无外部依赖）
│   └── engine/
│       ├── rules.ts              # 规则目录、map 结构分析、密钥/路径/指令特征正则
│       ├── static-scan.ts         # 产物静态递归扫描 + 合规检查
│       ├── root-cause.ts          # 读取 vite.config/.env 定位配置行根因
│       ├── chrome-cdp.ts          # 内置 WebSocket 直连 Chrome 的 CDP 客户端
│       ├── local-server.ts        # 审计/演示用静态服务器 + mock API + 三种 profile
│       ├── network-probe.ts       # 真实浏览器导航/点击/采集 Network 域/拉取 map
│       ├── network-audit.ts       # 流量响应头与响应体规则分析
│       └── auditor.ts            # 编排、根因关联、严重度汇总、AuditReport
├── tools/
│   ├── build? 不，构建编排在 scripts/
│   ├── finalize-internal-maps.ts  # 06 构建后 map 移出 dist + manifest + 强校验
│   ├── restore-stack.ts           # ★ 离线压缩堆栈 → 原始 TS 行列还原 CLI/库
│   ├── verify-compliant.ts       # ★ 06 端到端还原 + 浏览器合规断言
│   ├── check-coverage.ts          # 六场景规则覆盖矩阵验收
│   └── serve-dist.ts             # 场景静态服务器 CLI
├── scripts/build-all.ts           # 一键构建六场景（生成 .env、构建、隔离）
├── internal-maps/06-compliant/    # ★ 离线内部映射（禁止部署）：map + manifest + 样例堆栈 + README
├── dist/scenarios/<id>/           # 六场景构建产物（gitignore）
└── reports/                       # 审计 JSON/HTML、堆栈校验、覆盖自检、构建摘要
```

---

## 4. 审计器如何“精准揪出”

### 4.1 静态产物通道（`--mode static`）

递归扫描 `dist/scenarios/<id>` 全部文本/映射文件：

- **Source Map 本体**：任何发布目录内的 `.map` → `SM_MAP_FILE_PUBLIC`；解析 `version/sources/sourcesContent/mappings`：
  - 含 `sourcesContent` 全文 → `SM_SOURCES_CONTENT`（critical，统计文件数与字符数）；
  - `sources`/`sourcesContent` 命中 `/Users/<用户>/...`、`/home/<用户>/...`、`C:\Users\...` → `SM_ABSOLUTE_PATH`（critical）；
  - `sources` 出现 `src/features/...`、`packages/...` → `SM_SOURCE_TREE_EXPOSED`（medium）；
  - map 文件位于 `assets/vendor`、`node_modules` 或含 `legacy-widget` → `SM_DEPENDENCY_MAP_RESIDUAL`（high）。
- **脚本/样式文本**：
  - `//# sourceMappingURL=data:application/json...;base64,` → `SM_INLINE_DATA_URI`（critical），解码后对内嵌 map 跑同一套结构分析；正则兼容 `data:application/json;charset=utf-8;base64,` 这类带参数形态；
  - 外部 `sourceMappingURL=...` → `SM_REFERENCE_COMMENT`，并解析目标文件是否真实存在于产物；
  - 密钥特征：通用 `sk-...`、`*_live_*` 签名密钥、`tok_...`、AWS `AKIA/ASIA...`、GitHub `ghp_...`、Slack `xox...`、PEM 私钥块、`apiKey/secret/token = "长串"` 赋值型 → `SECRET_BUNDLED`（critical，证据脱敏）；
  - 高置信本机绝对路径字符串 → `PATH_ABSOLUTE_BUNDLE`（已排除 `/src/data/...` 这类相对片段与 `/Users/...` 教学示意文案，避免误报）。
- **合规基线检查**：无 map 文件、无映射指令、无密钥、内部 map manifest 存在 → `COMPLIANT_CLEAN`。

### 4.2 真实浏览器流量通道（`--mode live` / `all`）

`chrome-cdp.ts` 用 Node 22 内置 WebSocket 直连本机 Chrome（`--remote-debugging-port=0` + `DevToolsActivePort`），开启 `Network/Runtime/Page` 域：

1. 启动场景静态服务器（`local-server.ts`，含 `/api/*` mock，保证业务离线可用）；
2. 真实导航到 `/#/diagnosis`，等待 `documentElement.dataset.appReady`；
3. **点击页面上三个真实触发按钮** `[data-trigger="diagnose|render|async"]`，从 `window.__medAftersales.getCaptured()` 读取浏览器实际捕获的压缩堆栈；
4. 从响应头与脚本体收集映射候选，并**主动经页面 `fetch` 拉取产物中存在的全部 `.map`**（含未被页面引用的 04 残留 map）——这些请求同样被 CDP Network 域记录，从而证明映射对终端用户可达；
5. `network-audit.ts` 对每条请求的响应头（`SourceMap`/`X-SourceMap`/`Source-Map`）、状态码、响应体执行与静态通道相同的规则：
   - 响应头隐式指向 → `NET_SOURCE_MAP_HEADER`；
   - 成功的 `.map` 请求 → `NET_MAP_FETCHED`；
   - 响应体中的内联映射/引用/密钥 → 同源规则的 network 发现 + 汇总 `NET_BODY_LEAK`。

### 4.3 配置根因（不是只报现象）

`root-cause.ts` 直接读取每个场景的 `vite.config.ts` 与生成的 `.env`，给出**文件:行号 + 配置片段 + 机理 + 修复建议**，并按规则类型关联到每条 finding。例如：

- 01：`scenarios/01-public-map/vite.config.ts:29` → `sourcemap: true`；
- 02：`.../02-inline-map/vite.config.ts:30` → `sourcemap: 'inline'`；
- 03：配置第 32 行 `sourcemap: true` + 剥注释插件行 + `audit/engine/local-server.ts:113` 的 `res.setHeader('SourceMap', ...)`；
- 04：`scenarios/04-dep-residual/vite.config.ts:39` 的 `copyLegacyDependencyResidual(...)` + `packages/legacy-med-widget/scripts/build.mjs` 中改写绝对 sources 的行；
- 05：`scenarios/05-env-leak/.env:4–7` 四个 `VITE_*` 密钥变量，且每条密钥 finding 按命中值**精确关联**到对应变量行；
- 06：`sourcemap: 'hidden'` 控制项 + `tools/finalize-internal-maps.ts` 的 map 移动与强校验 + strict 安全头。

### 4.4 退出码与产物

- 任一受审场景存在 `critical/high/medium` 发现 → 该场景 `status=fail`，整个报告 `hasRisk=true`，CLI **退出码 1**；全部通过 → `0`；用法/运行错误 → `2`。
- 每次 CLI 运行写出：
  - `reports/audit-results.json`（完整结构化结果，含每条 finding 的证据、位置、根因、网络请求与捕获堆栈）；
  - `reports/audit-report.html`（自包含报告，双击即可离线打开；内含规则×场景命中矩阵、严重度筛选、根因卡片、流量明细与压缩堆栈）。
- `npm run dashboard` 提供同一套渲染的交互看板：模式切换（静态/流量/全部）、重新巡检、一键运行堆栈还原校验。

---

## 5. 合规版离线堆栈还原方案（需求 3 的落地）

### 5.1 隔离流程

1. 06 使用 `sourcemap: 'hidden'`：Vite 生成与压缩产物严格对应的 `index-[hash].js.map`，但**不在 JS 中写入任何 `sourceMappingURL`**；
2. `scripts/build-all.ts` 在 06 构建后调用 `tools/finalize-internal-maps.ts`：把 `dist` 内所有 `.map` 移动到 `internal-maps/06-compliant/`（清理旧哈希），写 `manifest.json`（map ↔ 浏览器产物 ↔ sources 清单）与保管说明，并**强校验** dist 无残留 map、所有 JS/CSS 无映射指令；
3. 巡检服务器 `--profile strict` 不发任何映射头，且 map 已不在发布目录 → `/assets/index-[hash].js.map` 返回 404（已实测）。

因此浏览器侧（以及任何拿到静态包的人）看不到映射引用、原始源码片段或密钥；内部 map 仅由售后诊断团队离线使用。

### 5.2 还原工具

`tools/restore-stack.ts` 使用 `source-map-js` 的 `SourceMapConsumer`：

- 解析 V8/Chrome 堆栈帧（含 `at async fn (url:line:col)`、匿名帧、`new Fn`）；
- 关键约定：**V8 堆栈列号为 1-based，source map 列为 0-based，还原时 `column - 1`**（已用双向映射实测确认：`generatedPositionFor(orig 24:10) = gen col 6768`，而堆栈报 `1:6769`）；
- 只映射属于目标 bundle 的帧，`<anonymous>`/CDP 包装帧如实标记“未映射”，不产生牵强映射；
- 把 map 中 `../../../../src/...` 形式的 sources 解析回仓库逻辑路径（map 已移目录，工具同时尝试 map 相对路径、仓库根后缀匹配与 `sourcesContent`）；
- 输出原始函数名、`原始TS文件:行:列`、压缩位置对照，`--snippet` 还可打印原始源码上下文。

```bash
# 还原端到端校验时保存的真实样例堆栈（点击页面按钮捕获）
npm run restore

# 还原你自己从浏览器/监控平台拿到的堆栈
npx tsx tools/restore-stack.ts --stack ./captured-stack.txt \
  --map internal-maps/06-compliant/index-CzJ1vxwe.js.map --snippet
```

### 5.3 100% 准确性的自动证明

`npm run verify:stack` 用真实 Chrome 点击三个触发按钮，捕获压缩堆栈 → 用内部 map 还原 → 在原始 TS 中定位 `@audit-expect` 标记下方 `throw new <Error>` 的 `new` 锚点，逐行列断言。最近一次实测（Chrome 158）结果：

| 触发 | 压缩帧 | 还原结果 | 源码锚点 | 断言 |
|------|--------|----------|----------|------|
| `E-DIAG-001` 诊断引擎 | `index-CzJ1vxwe.js:1:6769` | `src/features/diagnosis/diagnose.ts:24:10` | 标记第 23 行 → `throw new DiagnosisEngineError(` 第 24 行 `new` 列 10 | ✅ 行+列精确一致 |
| `MED-RENDER-002` 文档渲染 | `index-CzJ1vxwe.js:14:68` | `src/features/docs/doc-renderer.ts:89:10` | 标记第 88 行 → 第 89 行 `new` 列 10 | ✅ |
| `E-ASYNC-002` 异步报告 | `index-CzJ1vxwe.js:14:1098` | `src/features/diagnosis/report-loader.ts:44:10` | 标记第 43 行 → 第 44 行 `new` 列 10 | ✅ |

同时 5 项浏览器合规断言全部 PASS：无成功 `.map` 请求、无 SourceMap 响应头、脚本响应体无映射指令、无密钥、场景徽章确为 `06-compliant`。完整机器结果见 `reports/stack-verification.json`，全部原始堆栈见 `reports/captured-stacks.json`。

---

## 6. 手工对照体验

```bash
# 分别启动事故场景，用浏览器打开对应端口，进入「故障诊断」页点击三个红色触发按钮
npx tsx tools/serve-dist.ts --scenario 01-public-map     # http://127.0.0.1:4101
npx tsx tools/serve-dist.ts --scenario 02-inline-map     # 4102，View Source 可见 base64 内联 map
npx tsx tools/serve-dist.ts --scenario 03-header-map     # 4103，DevTools Network 看 JS 响应 SourceMap 头
npx tsx tools/serve-dist.ts --scenario 04-dep-residual   # 4104，/assets/vendor/legacy-widget/legacy-widget.js.map 可直接下载
npx tsx tools/serve-dist.ts --scenario 05-env-leak       # 4105，在 JS 中搜索 sk-med-live 可见明文密钥
npm run serve:06                                         # 4106，任何 .map 均 404，堆栈只能离线还原
```

六个页面右上角都有当前场景徽章，「场景与合规」页展示构建配置、环境变量脱敏状态与审计命令；诊断页的堆栈面板支持复制堆栈、导出 JSON，直接喂给 `restore-stack.ts`。

---

## 7. 接入 CI / 二次开发

- **合规门禁**：`npm run build:all && npx tsx audit/cli.ts --mode static --scenario 06-compliant`，退出码非 0 即阻断发布；
- **全量回归矩阵**：`npm run check:coverage`（内部会重跑 all 审计并核对每个场景的预期规则）；
- **新增泄漏规则**：在 `audit/engine/rules.ts` 的 `RULE_CATALOG` 与正则中登记，`static-scan.ts` / `network-audit.ts` 会自动复用；
- **新增场景**：在 `scenarios/registry.ts` 增加一条元数据（含 env、端口、profile、预期规则与触发锚点），添加 `scenarios/<id>/vite.config.ts`，`scripts/build-all.ts`、审计器、看板与自检会自动纳入；
- 审计器与还原工具均为纯本地 TypeScript，不向任何外部服务发送数据；Chrome 仅以 headless 方式访问 `127.0.0.1` 场景服务器。

## 8. 故障排查

- **找不到 Chrome**：设置 `CHROME_BIN` 指向 Chrome/Chromium 可执行文件；或安装 Chrome / Playwright Chromium 缓存。
- **端口占用**：审计采集会在登记端口被占时自动回退随机端口；手工 `serve-dist` 可用 `--port` 改端口；看板用 `--port`。
- **产物缺失（`BUILD_MISSING`）**：先执行 `npm run build:all`。
- **还原列差 1**：本工程已按 V8 1-based 约定校正；若使用其他运行时（如部分监控 SDK 已转 0-based），可用 `restoreStackWithMap(stack, map, { columnOffset: 0 })`。
- **全新克隆后 `.env` 不存在**：正常现象——`.env` 被 gitignore，`build:all` 会依据 `scenarios/registry.ts` 自动生成。
