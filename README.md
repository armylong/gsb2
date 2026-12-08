# 纸品库存价签：两种语言，为什么浏览器拖进几十份语言文件

一个很小的纸张库存价签页。它只有两种应用语言（中文、英文），但**全量构建**的产物里会躺着 95 份 date-fns 日期语言文件，打开任一页时浏览器把它们全部拉下来。本仓库把两种构建方式并排放着，为的是让接手的人能自己看、自己数、自己复现：

- 全量构建：一次构建，两个语言入口共用同一份资源产物（95 份日期语言全部预载）。
- 按语言构建：中文、英文各构建一次，每个入口只带自己的语言，另一种切换时才取。

同一个页面、同一张价签、同一套文案和回退规则；差别只在发布结果的形状。

## 快速开始

```bash
npm install

npm run build      # 全量 + 按语言 + 产物清单 + 总览页
npm run serve      # http://127.0.0.1:4173/
```

打开 <http://127.0.0.1:4173/> 是发布对照总览。四个入口都可直达：

| 入口 | 地址 |
| --- | --- |
| 全量 · 中文 | <http://127.0.0.1:4173/full/zh-CN/> |
| 全量 · 英文 | <http://127.0.0.1:4173/full/en-US/> |
| 按语言 · 中文 | <http://127.0.0.1:4173/split/zh-CN/> |
| 按语言 · 英文 | <http://127.0.0.1:4173/split/en-US/> |

任一入口打开就是一张完整的价签。初始语言由入口决定，不是浏览器探测。

真实浏览器实测（冷开 → 切换 → 回切）：

```bash
npm run measure    # 需要本机 Chrome；可用 CHROME_PATH 指定
npm run verify     # 核对产物清单、回退链与实测结果
```

`npm run measure` 会自己起服务、开 Chrome、按阶段记录请求，结果写到 `artifacts/measurements.json`；`npm run verify` 不依赖浏览器也能核对大部分事实（18 项），跑过 measure 后会再加上实测核对（共 42 项）。

## 页面里能看到什么

价签包含编号、品名、库存、起订量、每张单价、生效日期、产地批次。两种语言各有自己的货币、小数位和复数条目：

| 语言 | 货币 | 小数位 | 复数 | 日期语言 |
| --- | --- | --- | --- | --- |
| zh-CN | CNY | 2 | 只有 `other` | date-fns `zh-CN` |
| en-US | USD | 3 | `one` / `other` | date-fns `en-US` |

**切换语言只做展示，不换算金额。** 同一个数字 `0.468` 在中文页显示为 `¥0.47`，在英文页显示为 `$0.468`——货币符号和小数位变了，数字本身没动。页脚写明了这一点。

### 切换时旧页保持可读

点切换按钮后，状态行先变成「正在把 English (US) 装载到位…旧价签保持可读」，然后：

1. 取回目标语言包（按语言构建时，这一步是网络请求）；
2. 取回目标语言的日期语言；
3. 在脱离文档的 `template` 里一次性构建完整的新语言视图；
4. 才把 `#app` 的子树整体替换。

因此切换过程中不会出现「标题已经换英文、字段还是中文」的中间态。测量脚本会拦住动态 chunk，确认旧页在这段时间仍然可读：

```
切换中旧页可读性（split/zh-CN）：OK
  titleDuringSwitch: 纸品库存价签
  statusDuringSwitch: 正在把 English (US) 装载到位…旧价签保持可读
  titleAfterSwitch: Paper stock price tags
```

## 缺失翻译从哪取默认值

默认语言（源语言）是 `zh-CN`。`en-US` 是故意留了三处空白的样例包：

```
value.provenance   产地批次
note.unit          每刀 500 张；每张单价按两位小数展示。
unit.plural        复数类别 {category}（count={count}）
```

解析顺序固定为：

1. 当前语言包；
2. 默认语言包 `zh-CN`；
3. 键名占位 `⟦key⟧`。

页面上的每个回退字段都有橙色徽标（`回退自 默认语言 zh-CN` / `fallback: default language zh-CN`），右侧「发布体检」里还有一份逐键的回退记录。

**两种情况都已覆盖：**

- **直接进英文页**（`/full/en-US/` 或 `/split/en-US/`）：三处回退立刻出现。按语言构建的英文入口不含中文包，渲染前会先把 `zh-CN` 作为回退来源动态取回；体检里如实标注为「运行时请求」。
- **来回切换**（中文 → 英文 → 中文）：切到英文时出现 3 条回退，切回中文后归零。回切后的页面上不会残留回退记录。

`npm run verify` 会核对这三个键确实都回退到 `zh-CN`，且中文页回退数为 0。

## 为什么「只有两种语言，却拖进几十份语言文件」

页面用 date-fns 格式化英文日期。全量构建的入口这样写：

```js
// src/lib/date-locales-full.js
import * as ALL_LOCALES from 'date-fns/locale';
const CATALOG = new Map(Object.values(ALL_LOCALES).map((locale) => [locale.code, locale]));
```

`date-fns/locale` 是个桶文件，导出 95 个日期语言。`Object.values` 遍历整个命名空间，打包器无法 tree-shake 掉任何一个。于是产物里 95 份日期语言各自成了独立的 chunk，**全部是入口页的静态 `modulepreload`**。

注意一个容易踩的点：如果只写 `import { zhCN, enUS } from 'date-fns/locale'`，其余 93 份会被摇掉，产物里反而是干净的——看起来没问题，但这个写法本身也把整个桶拉进了依赖图，只是被优化掉了。要用 `Object.values` 这种「确实需要全部」的写法，才能稳定复现问题。

> 另外，Vite 8 底层是 rolldown，`output.manualChunks` 会被忽略；本仓库改用 `output.codeSplitting.groups`（见 `config/chunks.mjs`），否则语言文件会挤成几个大 chunk，数不清。

## 发布结果实测

以下数字由 `npm run measure` 在真实 Chrome（无头、新上下文、无缓存）中测得，`transferBytes` 取 HTTP `content-length`。

### 冷开

| 入口 | 请求文件 | 传输 | 语言资源 | 其中日期语言 |
| --- | --- | --- | --- | --- |
| 全量 · zh-CN | **104** | 196.4 KB | 99 | **95** |
| 全量 · en-US | **104** | 196.4 KB | 99 | **95** |
| 按语言 · zh-CN | **7** | 11.6 KB | 3 | **1** |
| 按语言 · en-US | **7** | 12.2 KB | 4 | **1** |

按语言 · en-US 的冷开有 4 份语言资源：英文应用包 + 英文日期语言 + 中文应用包（回退来源，动态取回）+ 日期语言共享 helper。静态闭包是 6 个文件（入口 HTML、`app.js`、英文包、英文日期语言、helper、样式），第 7 个请求就是那份回退用的中文包。

### 切换 / 回切

| 入口 | 切到另一语言 | 回切 |
| --- | --- | --- |
| 全量 | **0** 个请求（两种语言都在内存里） | 0 |
| 按语言 | **2** 个文件（另一语言的包 + 日期语言） | 0（模块已在内存，无需再请求） |

### 产物清单 vs 源文件

`artifacts/manifest.json` 里的「静态文件闭包」是打开入口一定会加载的文件（HTML 引用 + 静态 import 递归，不含动态 import）。它与源码闭包的对照：

| 入口 | 源模块闭包（未打包） | 构建产物（冷开实际传输） |
| --- | --- | --- |
| 全量 · zh-CN | 548 个文件 / 1.12 MB | 104 个文件 / 196.4 KB（含入口 HTML） |
| 按语言 · zh-CN | 25 个文件 / 50.7 KB | 7 个文件 / 11.6 KB（含入口 HTML） |
| 按语言 · en-US | 18 个文件 / 38.9 KB | 6 个静态文件 / 10.9 KB，冷开加回退包共 7 个 / 12.2 KB |

### 文件改写前后的传输差距

服务器对 `/full/`、`/split/` 开启 gzip；`/baseline/` 提供**完全相同的内容但不压缩、不加上改写头**。同一入口各冷开一次：

| 入口 | 改写前（未压缩） | 改写后（gzip） | 节省 |
| --- | --- | --- | --- |
| 全量 · zh-CN | 661.2 KB / 104 文件 | 196.4 KB / 104 文件 | 70.3% |
| 按语言 · zh-CN | 30.5 KB / 7 文件 | 11.6 KB / 7 文件 | 62.1% |
| 按语言 · en-US | 31.9 KB / 7 文件 | 12.2 KB / 7 文件 | 61.8% |

这里的「改写」指服务端按 `Accept-Encoding` 输出 gzip 并回填正确的 `content-length`；文件集合与文件名不变。

`npm run verify` 还会核对「币种只展示」：同一张价签在两种语言下的原始金额都是 `0.468`，只按语言换成 `¥0.47` / `$0.468` 的展示形式，`data-amount` 不变。

## 想亲手确认

1. `npm run build && npm run serve`，打开 `/full/zh-CN/`，网络面板按 `assets` 过滤——会看到 95 个 `date-locale-*.js` 排在入口的预载列表里。
2. 打开 `/split/zh-CN/`，同样过滤——只有 1 个 `date-locale-zh-CN-*.js`；点「English (US)」，面板里新增 `lang-pack-en-US-*.js` 和 `date-locale-en-US-*.js` 两个请求。
3. 打开 `/baseline/full/zh-CN/` 与 `/full/zh-CN/` 各刷新一次，对比传输大小。
4. 打开 `/split/en-US/`，看价签上的橙色回退徽标与右侧逐键回退记录，再切到中文、切回英文，看回退记录的出现与消失。

## 目录

```
src/
  app.js                  渲染、切换（template 整体替换）、体检面板
  data/tag.js             价签数字（不随语言变化）
  lib/i18n.js             回退链、复数、键清单
  lib/format.js           货币/小数位/日期格式化（日期取自 date-fns 语言包数据）
  lib/pack-source.js      语言包仓库：静态入口包 + 动态按需包，记录来源
  lib/date-locales-full.js   全量：桶导入全部 95 份日期语言
  lib/date-locales-split.js  按语言：入口带 1 份，另一种动态取
  packs/zh-CN.js          默认语言；回退来源
  packs/en-US.js          故意缺三条，演示回退
  entries/*.js            四个入口
sites/                    四个入口的 HTML
config/vite.full.config.mjs / scripts/build-split.mjs   两套构建
scripts/serve.mjs         本地服务（含 /baseline 未压缩基线）
scripts/manifest.mjs      产物清单
scripts/measure.mjs       真实 Chrome 实测
scripts/verify.mjs        可重复的事实核对
artifacts/                两者生成的 JSON（已在 .gitignore，重新跑即可再生）
```

全量构建里，`zh-CN` 和 `en-US` 两个入口共享同一份 `dist/full`（HTML 各自一份，资源同一套）；按语言构建里每个语言目录自带完整的 `assets`。
