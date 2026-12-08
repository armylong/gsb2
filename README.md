# 课堂虚构标记速查 · 发布检查小样

一个用于讲清「产物占多少 / 传输时多少 / 浏览器解开后多少」三个字节口径的完整小样。
页面里所有标记**均为虚构的课堂教学符号**，与现实世界任何危险品标识、法规标识没有对应关系。

## 一、它解决什么问题

拆包（code splitting）后构建产物体积变小，但慢网实测反而多下字节，常见原因是某个按需资源没走压缩。
本仓库把应用、发布服务器、真实浏览器测量和报告串成一条可复现的流水线，并能**精确重现「只有某一个按需资源仍按原始大小传输」**的事故。

三个字节口径（对到同一资源）：

| 口径 | 含义 | 数据来源 |
| --- | --- | --- |
| 产物字节 | 磁盘上构建产物的原始大小（≈ 浏览器解码后大小） | `scripts/build-record.mjs` |
| 传输字节 | 实际在网络上发送的压缩后字节 | Chrome `content-length` + 服务器访问日志 |
| 解码字节 | 浏览器解压、解析后的字节 | Chrome Resource Timing `decodedBodySize` |

构建记录同时给出每个文件的 gzip / brotli 参考值，便于和线上协商到的编码对照。

## 二、目录结构

```
index.html                 入口
src/
  data/
    catalog.js             虚构符号目录（搜索用的轻量字段，进主包）
    explanations.json      解释索引（大体积、高压缩率，按需加载，由生成器产出）
    gen-explanations.mjs   确定性生成器（无随机/时间戳，两次构建字节一致）
  js/
    search.js              标题/图例/代码/关键词检索（纯函数）
    router.js              同时支持 path 与 hash 两种深链接
    explanations.js        解释索引按需加载器（动态 import + fetch，会话内缓存）
  main.js / styles.css     渲染与样式
server/server.mjs          本地发布服务器（gzip/br、缓存、304、SPA 回退、访问日志）
scripts/
  build-record.mjs         构建三口径记录
  audit.mjs                真实 Chrome 重放 + 三方对账 + 报告
```

## 三、常用命令

```bash
npm install
npm run gen:data           # 重新生成解释索引（确定性输出）
npm run build              # vite build + 生成 reports/build-records/build-record.{json,md}
npm run serve              # 正常发布服务器（默认 http://127.0.0.1:4173）
npm run serve:regression   # 事故复现：explanations JSON 强制不压缩
npm run audit              # 单场景（healthy）真实 Chrome 审计
npm run check:release      # healthy + regression 双场景完整发布检查
```

退出码即发布门禁：存在任何 `fail` 级问题返回 1，否则 0。
因此 `check:release` 在 regression 场景下**预期返回 1**——它确实抓到了那个未压缩的按需资源；
`npm run audit`（仅 healthy）应返回 0。日常门禁只需跑 healthy 单场景，regression 用于演示/验证检测器有效。

Chrome 路径默认取 macOS 的 Google Chrome；其他平台用环境变量 `CHROME_PATH` 覆盖。

## 四、应用能力（对应需求 1、4）

- 查询页可按**标题、图例、代码、关键词**检索，输入即过滤，搜索词同步进 URL（`?q=`）。
- **解释索引只在用到时加载**：进入详情不下载，点击「打开解释」或深链接带 `?explain=1` 时才发起请求。
- **入口与深链接都可访问**，且同一份内容支持两种加载路径：
  - path 模式：`/symbol/paint-ripple?explain=1`（依赖服务器 SPA 回退）
  - hash 模式：`/#/symbol/paint-ripple?explain=1`（纯静态也能深链接）
- 审计会分别用两条路径打开同一详情，断言渲染的标题、讲解小节数完全一致。

## 五、本地发布环境（对应需求 2）

`server/server.mjs` 无第三方依赖：

- 按 `Accept-Encoding` 协商 **gzip / brotli**，压缩结果带内容哈希缓存。
- `/assets/` 下带内容哈希的文件 `immutable` 长缓存；`index.html` 用 `no-cache` + 内容 ETag，支持 304 复访。
- 未知无扩展名路径回退 `index.html`，支撑 path 深链接。
- `NO_COMPRESS=<正则>` 命中的资源强制 `identity` 传输。`serve:regression` 用
  `explanations-.*\.json$` 精确复现「唯独按需解释索引没压缩」。
- `ACCESS_LOG=<文件>` 把结构化访问日志逐行写文件，作为服务端发送字节的权威口径。
- 另有 `FORCE_ENCODING=gzip|br|identity` 便于做编码对照实验。

## 六、审计如何避免误判（对应需求 3、4）

`scripts/audit.mjs` 用 puppeteer-core 驱动**真实 Chrome headless**，在 Slow 3G
（400 kbps、RTT 400ms）下重放，并对每个资源做三方对账：

1. **浏览器实收**：网络 200 取 `content-length`（压缩后字节）；缓存命中记 0。
   - 注意不能用 Puppeteer 的 `response.buffer()`，它会自动解压，拿到的是解码字节而非线上字节。
2. **浏览器解码后**：Resource Timing 的 `decodedBodySize`，与构建记录 `bytesRaw` 比对。
3. **构建记录**：按路径 join，给出原始/gzip/br 三个参考值与角色（entry / dynamic-entry / asset）。
4. **服务器发送**：按每次访问的日志字节区间切片，只对该访问自己的请求。

判定规则：

- `UNCOMPRESSED_ON_WIRE` 只在**网络 200、非缓存、identity 编码且传输字节等于原始字节**时触发；
- **缓存命中（304 或 transferSize=0）单列到「复访缓存」表，绝不计入压缩收益**，因此不会把缓存省下来的字节误判成压缩效果；
- 解码字节 ≠ 构建记录、浏览器实收 ≠ 服务器发送，都会产生 `*_MISMATCH` 失败项。

## 七、重放的访问序列（对应需求 5）

每个场景跑四类访问，前三个用独立/复用的磁盘画像区分冷与暖：

| 访问 | 画像 | 路径 | 目的 |
| --- | --- | --- | --- |
| cold-entry | 全新冷画像 | 首页搜索→详情→首次开解释 | 冷访问 + 首次按需加载（交互路径） |
| warm-revisit | 复用同一画像 | 同上 | 复访，验证缓存命中并单列 |
| cold-deep-path | 另一个冷画像 | path 深链接 `?explain=1` | 深链接冷加载 |
| cold-deep-hash | 同画像 | hash 深链接 `?explain=1` | 第二种加载路径同内容 |

每次访问产出截图（首页/详情/解释/复访/深链接）、Resource Timing、导航计时与墙钟耗时，
连同原始 JSON 和服务器访问日志一起落到 `reports/audit/<时间戳>-<场景>/`。

## 八、如何读报告

`reports/audit/<时间戳>-<场景>/REPORT.md`：

- 顶部「检查结论」列出失败/告警；healthy 场景应无任何未压缩项，regression 场景应点名 explanations JSON。
- 每个访问一张资源表，把浏览器实收、解码后、构建三口径、服务器发送对到同一行。
- 「复访缓存」单独成表，只列缓存命中与解码字节，不参与压缩判断。
- 「两路径内容一致性」给出交互路径与深链接路径的渲染断言结果。

一次典型对照（Slow 3G，解释索引约 205KB 原始）：

| 场景 | 冷访问传输 | 编码 | 冷访问墙钟 | 复访传输 |
| --- | ---: | --- | ---: | ---: |
| healthy | ~4.5 KB | br | ~3.1 s | 0（缓存） |
| regression | 205 KB | identity | ~7.0 s | 0（缓存） |

这正是「构建产物没变、只改发布压缩配置」导致慢网多下 ~200KB、耗时翻倍的直接证据。

## 九、关键实现陷阱（已在代码注释标注）

- 按需加载器里不要用会 `return null` 的 `.catch`，minify 后会把 reject 吞成 resolve(null)。
- Vite 会把 `import().then(fetch)` 链包进 `__vitePreload` helper；应把「取 URL」与「fetch」拆成两步。
- 渲染层可选链要写完整（`data?.records?.find`），否则 `null.records.find` 会打挂整个渲染。
- 服务器 ETag 要基于**内容哈希**而非秒级 mtime，避免同秒重建产生陈旧协商。
- brotli 选项键必须是数字常量 `zlib.constants.BROTLI_PARAM_QUALITY`。
