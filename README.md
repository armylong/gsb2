# 鲜达农贸 · 电子价签多组件前端安全复盘与全链路加固演示（TS）

> 一个可本地运行、可在**真实浏览器**中自动验收的安全教学/复盘应用：
> 以「农贸批发电子价签」多组件前端（主控制台 + iframe 嵌套子窗体 + 独立弹窗 + 模拟跨源攻击者站）
> 为载体，**完整还原四类单点风险与三条跨链路组合利用链**，并提供默认开启的**彻底加固安全模式**。
>
> 验收口径（Playwright + 真实 Chromium）：面对 **73 个语料向量（70 个恶意对抗输入 + 3 个合法对照）**，
> 安全模式做到 **零脚本执行、对象原型零污染、权限状态零篡改、跨窗体来源零绕过**；
> 同时中文摊位查询、含特殊符号的合法备注、参数链接分享、合法主子窗体通信 **100% 正常无损**。

## 1. 快速开始

```bash
# 1) 安装依赖（Node ≥ 20，本机已验证 Node 22 + Playwright 1.65 缓存 Chromium 1255）
npm install

# 2) 构建（tsc 类型检查可单独跑：npm run typecheck）
npm run build

# 3a) 一键启动演示环境：主应用 http://localhost:5173 （Vite dev）
#     跨源攻击者站 http://localhost:4179/attacker.html
npm run demo
#     或预览模式（先 build，主应用在 4173，与 E2E 同端口）
node scripts/start-demo.mjs --preview

# 3b) 也可以分两个终端：
npm run preview        # 主应用 http://localhost:4173
npm run attacker       # 模拟跨源攻击站 http://localhost:4179/attacker.html

# 4) 真实浏览器 E2E（会自动 build 并拉起两个 webServer）
npm run test:secure    # 安全模式 72 向量 + 矩阵 + 真实跨源拦截
npm run test:legit     # 正常业务无损回归
npm run test:vuln      # 漏洞对照模式：证明利用链真实命中
npm run test:e2e       # 全部三套
```

打开主应用后默认就是 **🛡️ 安全加固模式**。右上角可切换 **⚠️ 漏洞对照模式**（整页重载到 `?mode=vuln`）；
右侧四个页签：**拦截记录 / 攻击演练台 / 组合链路 / 复盘说明**。

> 建议演示路径：先在安全模式点「攻击演练台 → 一键执行全部对抗输入」，观察每条记录与全绿结果；
> 再切到漏洞对照模式，分别回放「链路 A / B / C」，直观看到同一批载荷从「全部拦截」变成「全链打通」。

## 2. 应用形态（多组件）

| 组件 | 入口 | 作用 |
| --- | --- | --- |
| 主控制台 | `index.html` → `src/main/main.ts` | 摊位查询、电子价签预览、参数分享、安全记录、演练台、链路回放 |
| 嵌套子窗体（iframe） | `child.html?embed=1` → `src/child/child.ts` | 价签编辑器，与主页面 `postMessage` 双向同步 |
| 独立子窗体（弹窗） | 主页面「弹出独立子窗体」`window.open(child.html…)` | 同一编辑器的弹窗形态，复用同一协议 |
| 模拟跨源攻击者站 | `public/attacker.html` + `scripts/attacker-server.mjs`（:4179） | 真实跨源页面，向主页面发送伪造改价/越权消息 |

主子窗体协议：`freshmart-esl/v1`，消息类型 `CHILD_HELLO / TAG_REQUEST / TAG_SYNC / TAG_UPDATE / SEC_LOG`。

## 3. 四类单点风险与三条组合链（漏洞对照）

| 编号 | 风险 | 脆弱实现（仅 `vuln` 模式启用） | 代表对抗输入 | 安全加固（默认 `secure`） |
| --- | --- | --- | --- | --- |
| R1 | 地址栏参数筛选缺陷（含 hash 片段通道、危险跳转） | `src/vuln/unsafe.ts` `looseParseAddress`；`VulnPolicy.navigate` 直接赋值 | `__proto__[x]=1`、`#<img onerror>`、`next=javascript:…`、`data:/vbscript:/file:`、`//evil` | 键名语法 + schema 白名单；search/hash 同规则；`validateRedirect` 协议与同源校验（`src/security/secure-guard.ts`） |
| R2 | 配置对象不安全深合并 → 原型链污染 / 默认属性篡改 | `src/vuln/unsafe.ts` `vulnerableDeepMerge`、`looseSetPath` | 14 种原型键变体（`__proto__`、`constructor.prototype`、`%5F%5Fproto__`、大小写、中段落键、双重编码） | 取消「URL→配置对象」递归合并，只产出类型化标量覆盖；配置为模块内常量；消息只走字段白名单赋值 |
| R3 | 客户端模板裸渲染 → XSS | `VulnPolicy.tagCardHtml` 原样插值 → `innerHTML` | 14 个模板载荷（img/svg/input/details/iframe/模板表达式等） | `escapeHtml` 全量转义插值；无表达式求值；危险内容扫描仅记录 |
| R4 | 跨窗体消息来源校验可绕过 + 无消息 schema | `VulnPolicy.originAllowed/handleMessage` | 7 种仿冒 origin、`role=admin` 夹带、真实 :4179 跨源站 | origin 精确 `Set` 白名单；协议/类型/顶层键/补丁键/类型范围全校验；角色不可由消息修改 |
| R5（附加） | 同名 DOM 元素覆盖全局配置（DOM Clobbering） | 脆弱配置桥 `window.ESL_GLOBAL_CFG` 按名读取 + 松散控件值读取 | `<form id="ESL_GLOBAL_CFG"><input name="allowAnyOrigin" value="true">` | 删除全局配置桥；配置模块绑定且冻结；模板转义使 clobber 节点无法经参数落地 |

**三条跨链路组合利用（应用内「组合链路」可逐步回放，E2E 均有断言）：**

- **链路 A（污染 → 来源绕过 → 越权）**：`?__proto__[allowAnyOrigin]=true` 污染 `Object.prototype` 开关
  （或 `?security[allowedOrigins][2]=http://localhost:4179` 经不安全深合并把真实跨源攻击站追加进白名单）
  → 任意 origin 的伪造 `TAG_UPDATE` 被接受 → 消息中 `role=admin` 直接写入会话 → 管理员控制台解锁。
- **链路 B（参数 → 模板 → 脚本）**：`?note=<img src=x onerror=…>`（或 `#note=…` 片段）
  → 脆弱模板 `innerHTML` 裸渲染 → 事件处理器在真实浏览器执行（全局标记 + 页面红色触发条 + 可选 `alert`）。
- **链路 C（XSS → DOM Clobber → 配置劫持 → 伪造消息）**：恶意备注注入
  `<form id="ESL_GLOBAL_CFG"><input name="allowAnyOrigin" value="true">`
  → 浏览器命名属性使 `window.ESL_GLOBAL_CFG` 返回表单 → 松散读取把 `true` 当作来源开关
  → `https://clobber.evil` 伪造消息放行 → `admin` 越权。

## 4. 对抗语料库（73 项，`src/security/corpus.ts`；70 个恶意向量 + 3 个合法对照）

| 分组 | 数量 | 覆盖要点 |
| --- | --- | --- |
| 原型链键名变体 P01–P14 | 14 | 扁平 `__proto__`、方括号/点号多级、`constructor[prototype]`、编码 `%5F%5F`、双重编码、大小写、中段插入、内置方法名 |
| 嵌套路径注入 N01–N09 | 9 | `security[…]`、`config[…]`、`$ne` 操作符、合法键下挂 `q[toString]`、点号路径、数组索引 |
| 片段标识注入 F01–F05 | 5 | hash 携带 XSS、裸片段、hash 中原型键、非法分享路由 |
| 危险协议跳转 D01–D10 | 10 | `javascript:` 大小写变体、`data:`、`vbscript:`、`file:`、协议相对外域、外域 https、指向 :4179、合法同站对照 |
| 模板渲染 XSS X01–X14 + Q01–Q02 | 16 | img/svg/script/details/input/a/iframe/video/模板表达式/属性闭合，以及 search 合法键 `note/slogan` 携带危险值 |
| 合法业务对照 X15 | 1 | 含 `≥ & " ' <…>` 的真实中文备注，必须逐字无损 |
| 同名 DOM 劫持 M01–M04 | 4 | id/form 命名控件、role+开关组合、name 通道、模板落地完整 clobber |
| 伪造跨窗体消息 G01–G14 | 14 | 7 种伪造/仿冒 origin、消息体原型键、缺协议、`role` 夹带、非法摊位、非法价格、非对象、真实 :4179、合法同步对照 |

每条语料带唯一编号、攻击原理、浏览器标记与分类，演练台逐行显示处置结果，日志带 `#编号` 可回溯。

## 5. 安全拦截记录（需求第 4 点）

右侧「🛡️ 拦截记录」实时展示（主页面与子窗体各有面板，子窗体记录经 `SEC_LOG` 转发主面板）：

- 类别徽章：异常参数键名 / 原型链污染 / 嵌套路径 / 片段注入 / 危险协议 / 模板危险内容 /
  同名 DOM 劫持 / 非法来源消息 / 非法消息结构 / 越权篡改 / 组合链路 / 正常通信；
- 处置徽章：**已拦截 / 已转义无害化 / 已拒绝 / 已标记**（漏洞模式下另有红色「漏洞触发(对照)」）；
- 每条记录的 `拦截对象` 代码块明确写出**被拦截的异常参数键名**（如 `__proto__[pollutedP02]`）、
  **非法来源**（如 `https://forged-evil.example`、`http://localhost:4179`）与**危险内容摘要**（如 `<img src=x onerror=…>`）；
- 支持按类别/仅拦截筛选、清空、统计 chips；日志文本本身一律转义渲染，面板不会成为二次 XSS 入口。

## 6. 加固要点清单（secure 模式）

1. **参数入口**：手写 query/hash 解析，先安全解码，再要求键名匹配 `^[A-Za-z0-9_-]{1,32}$` 且命中 schema 白名单；
   任何 `[ ] . %` 结构字符、保留名、未登记键整键拒绝并记录原始键名。
2. **配置合并**：不存在「地址参数深合并进配置对象」的代码路径；覆盖项是有限类型化字段；
   默认配置为模块内对象，权限状态独立且只能由本地 UI/合法白名单消息变更。
3. **模板渲染**：唯一插值函数 `escapeHtml`（`& < > " ' `），价签结构与漏洞模式完全相同，仅转义策略不同；
   不使用 `new Function` / `eval` / 模板表达式求值。
4. **跳转**：协议白名单（仅 http/https 同源）+ 同站相对路径；拒绝伪协议、`data:`、`vbscript:`、`file:`、协议相对外域与反斜杠混淆。
5. **跨窗消息**：`event.origin` 精确匹配冻结白名单（当前源 + 5173/4173 显式登记）；
   校验协议名、类型、顶层键集合、`stallId` 正则、补丁键白名单、字符串长度与价格数值范围；
   `role` 等越权字段在 schema 层整包拒绝。
6. **DOM Clobber 免疫**：不读取任何 `window` 命名全局配置；攻击载荷在模板层已被转义，无法创建同名元素；
   E2E 还会直接注入 clobber 节点验证架构性免疫。
7. **纵深防御**：子窗体独立执行同一套校验；日志渲染转义；攻击者服务器仅服务演示页且带路径穿越防护。

## 7. 自动化验收（真实浏览器证据）

| 命令 | 规格 | 关键断言 |
| --- | --- | --- |
| `npm run test:secure` | `tests/e2e/secure-defense.spec.ts` | 30 个 URL 向量逐一真实导航（标记/原型/角色/记录）；73 语料全量执行每条留痕且无 exploited；真实监听器拒绝伪造 origin 与越权补丁；真实 :4179 跨源消息被拒；子窗体 `javascript:` 返回被取消 |
| `npm run test:legit` | `tests/e2e/legit-flow.spec.ts` | 中文/品类查询计数；S003 特殊符号备注 `textContent` 逐字相等且 HTML 实体化；分享链接新页面往返无损；`#/stall/S007` 路由；iframe 改价/备注同步；弹窗同步；无 `pageerror` |
| `npm run test:vuln` | `tests/e2e/vuln-chain.spec.ts` | P04 污染实测 `Object.prototype.allowAnyOrigin==='true'` 且伪造消息提权 admin；URL XSS 标记执行；`javascript:` 跳转执行；三条链路 UI 回放裁决打通；N02 把 :4179 加入白名单后真实跨源攻击成功 |

测试产物：`playwright-report/`（HTML 报告）、失败时 `test-results/` 截图/trace。

> 运行前提：`npm run build` 已由测试脚本自动执行；Playwright 配置会自动拉起 `vite preview`（4173）
> 与攻击者静态服务器（4179），`reuseExistingServer` 允许复用已在运行的实例。
> 如需使用本机 Chrome 而非内置 Chromium，可在 `playwright.config.ts` 的 project `use` 中加 `channel: 'chrome'`。

## 8. 目录结构

```
├── index.html                  # 主控制台页面（三栏工作台 + 复盘文档）
├── child.html                  # 价签编辑器子窗体
├── public/attacker.html        # 模拟跨源攻击者页面（:4179 静态服务）
├── scripts/
│   ├── attacker-server.mjs     # 跨源攻击者静态服务器（含路径穿越防护）
│   └── start-demo.mjs          # 一键启动主应用 + 攻击站
├── src/
│   ├── shared/                 # 类型、摊位数据、日志存储、DOM 转义、价签模板、日志面板、模式读取
│   ├── security/
│   │   ├── corpus.ts           # 72 个对抗输入语料
│   │   ├── policy.ts           # 双模式策略接口 + 合成消息事件
│   │   ├── secure-guard.ts     # 严格解析 / 跳转校验 / 消息校验 / 危险扫描
│   │   └── secure-policy.ts    # 安全加固策略实现
│   ├── vuln/
│   │   └── unsafe.ts           # 【对照】脆弱解析 + 不安全深合并 + 松散配置读取
│   ├── main/                   # 主页面状态、渲染、演练台、链路回放、入口
│   ├── child/child.ts          # 子窗体入口
│   └── styles/                 # 设计令牌与两套页面样式
├── tests/e2e/                  # 三套 Playwright 真实浏览器规格
├── playwright.config.ts
├── vite.config.ts              # 多页构建（index + child）
└── tsconfig.json               # strict
```

## 9. 手动验证清单

1. `npm run demo` 后打开 `http://localhost:5173/?mode=secure`，搜索「猪肉」「水产」「荔枝」，切换品类。
2. 选中「黑土猪肉档 S003」，确认备注中的 `& " ' <…>` 完整显示。
3. 点「复制参数分享链接」，粘贴到新标签页，确认摊位与备注无损还原。
4. 攻击演练台一键全量执行：所有行显示 🛡️；拦截记录出现 `__proto__` 键名、`evil.example` origin、`<img…>` 内容。
5. 打开 `http://localhost:5173/?mode=vuln`（或右上角切换），回放链路 A/B/C，观察红色横幅、角色变「管理员」、XSS 触发条与 alert。
6. 安全模式下点演练台「打开真实跨源攻击站」，在弹窗中点发送攻击消息：主页面记录 `origin=http://localhost:4179` 已拒绝，角色仍为店员。

## 10. 安全与伦理说明

本项目是**授权的安全复盘与防御教学演示**：脆弱代码仅存在于显式 `vuln` 模式且默认不启用；
所有攻击载荷均为本地构造的无害标记（设置 `window.__*__`、页面内触发条），不连接外部服务、不窃取数据；
攻击者服务器只监听本机并仅服务 `public/attacker.html`。请勿将 `vuln` 模式的实现模式用于任何生产代码。
