# 资源优先级演习台 · 星野指南第 04 期

同一份电子指南、同一套视觉输出，做成两个本地生产入口：一个把所有图和代码都往前提，一个把关键示意图放在最前面、高清细节只在读者真的点开时才取。再配一组固定慢网，用真实 Chrome 跑两条路径（只浏览 / 立即打开高清图），把关键图何时被发现、何时真正开始下载、和谁一起抢带宽，全部画出来。

## 快速开始

```bash
npm run build      # 由同一个模板生成 demo/eager 与 demo/priority
npm run serve      # http://127.0.0.1:8787/harness/
npm run measure    # 真实 Chrome 跑 2 个慢网 × 2 个入口 × 2 条路径
npm run analyze    # 整理 records/ 成 records/analysis.json
npm run report     # 导出 docs/measurements.md
```

`npm run serve` 之后打开 <http://127.0.0.1:8787/harness/> 是演习台：慢网档位、操作路径、方案都能切换，也可以直接在页面里按当前条件再跑一次真实 Chrome（`harness/run.mjs` 会以后台进程启动，服务本身不会被阻塞）。

两个入口本身可以直接访问：

- <http://127.0.0.1:8787/eager/> — 方案 A，全部提前
- <http://127.0.0.1:8787/priority/> — 方案 B，关键图优先、高清图按需

## 两个入口的关系

两个入口由 `tools/build.mjs` 从 **同一份** `demo/src/page.html`、同一份样式、同一批图片和数据构建。差异只允许出现在：

1. `<head>` 里的预加载提示（方案 A 预载高清图、四张缩略图、星表、三个可选模块；方案 B 只提示关键图和下一屏的两张缩略图，且缩略图是 low）；
2. 入口脚本 `assets/js/entry.js`（方案 A 提前把全部资源塞进队列、并预先给高清图赋 `src`；方案 B 只把关键图标成 high、不碰高清图）；
3. 方案 A 额外携带三个可选模块（`assets/js/extra/*`）。

构建产物 `demo/build-manifest.json` 对每个文件记录 sha256。实测的 9 个共享资源（样式、共享脚本、两张主图、四张缩略图、星表）在两个入口里逐字节相同；首屏截图在两组慢网、两条路径下逐像素相同。演习台首页会把这份比对结果直接显示出来。

## 高清图只给真正要看的人

`demo/src/assets/js/guide-core.js` 里的详情查看器不会在任何标记里引用高清图。打开详情时，才在点击处理函数中把 `data-hires` 赋给 `<img>` 的 `src`。所以：

- 方案 B 只浏览：高清图**一次都没有请求**；
- 方案 B 点击：高清图请求从点击那一刻开始（测量里约在 3.1 s 处），此后管道上只剩它一个大图；
- 方案 A：高清图在首屏就和其他资源一起下载完（约 0.36 s 开始），点击时直接命中缓存，点击阶段零字节。

## 测量与证据

`harness/run.mjs` 用真实 Chrome（`/Applications/Google Chrome.app`，无头模式）通过 DevTools 协议采集：

- `Network.*`：请求 URL、时间、编码字节、缓存状态；
- Chrome trace：`ResourceSendRequest`（含 Chrome 自己标注的优先级）、绘制事件；
- 页面内 Resource Timing / Paint Timing / Element Timing（`PerformanceObserver` 在文档脚本前注入）；
- 首屏与打开高清后的截图。

每个运行结果写入 `records/<entry>-<path>-<preset>.json`；`harness/analyze.mjs` 汇总成 `records/analysis.json`（含关键图发现/开始时刻、竞争请求窗口、阶段字节、Completion 状态），`tools/report.mjs` 再导出 `docs/measurements.md`。

### 固定慢网

| 档位 | RTT | 下行 | 上行 |
| --- | --- | --- | --- |
| slow-a | 300 ms | 400 kbps | 200 kbps |
| slow-b | 120 ms | 900 kbps | 400 kbps |

两个档位都足以让「排队」与「真正开始」拉开可见的差距，也都足以让两条路径在合理时间内完成（点击路径最长一次约 4.7 s 完成高清图显示）。

### 最近一次实测的关键数字（slow-a）

| | 方案 A | 方案 B |
| --- | --- | --- |
| 关键图发现 | 405 ms | 362 ms |
| 关键图真正开始 | 1308 ms（排队 903 ms） | 363 ms（排队 1 ms） |
| 关键图下载窗口内同时占网的请求 | 12 个 | 5 个 |
| 首屏请求字节 | 149,414 B | 36,714 B |
| 点击阶段请求字节（点击路径） | 0 B | 61,252 B |
| 首屏完成 | 3956 ms | 1484 ms |

完整数据（两组慢网 × 两条路径 × 两个入口）见 `docs/measurements.md`。

## 目录

```
config/networks.json        固定慢网档位与点击延迟
demo/src/                   唯一的一份源码（模板、样式、共享脚本、图片、数据、入口脚本）
demo/eager/                 方案 A 构建产物
demo/priority/              方案 B 构建产物
demo/build-manifest.json    两个入口的逐文件 sha256
server/serve.mjs            本地服务（两个入口 + 演习台 + 重跑接口）
harness/run.mjs             真实 Chrome 测量
harness/analyze.mjs         测量结果整理
harness/console.*           演习台前端
records/                    测量原始记录与截图
tools/build.mjs             两个入口的构建
tools/make-assets.py        示意图与星表的确定性生成脚本
tools/report.mjs            导出 docs/measurements.md
docs/measurements.md        实测报告
```

## 重新生成素材

图片与星表都由 `tools/make-assets.py` 用固定随机种子生成，改完先 `npm run build` 再测量即可。素材不依赖任何外部下载。
