# 离线档案预览台 · 真实浏览器性能实测报告

- 运行时间：2026-12-11T00:54:43.439Z
- 浏览器：159.0.8154.59（/Applications/Google Chrome.app/Contents/MacOS/Google Chrome）
- 视口：1440×900，deviceScaleFactor=1
- 服务：scripts/serve.mjs 零依赖静态服务器（无压缩，环回）
- 固定夹具：2 份档案 / 每份 4 张表 / 共 8 张 PNG，全部 2600×1800，磁盘合计 619.7 KB

构建产物（dist，Vite 生产构建）：

| 文件 | 原始体积 | gzip |
| --- | ---: | ---: |
| index.html | 917 B | — |
| assets/index-CaQukIqn.css | 18.6 KB | 4.8 KB |
| assets/index-_9ABtzl8.js | 35.8 KB | 12.2 KB |

## 场景 A：纯正文路径（打开双栏 + 阅读正文，不碰表页）

| 指标 | 数值 |
| --- | --- |
| 首个输入呈现时间（apc:first-input，导航起点→输入控件骨架绘制） | 30.3 ms |
| 首个正文标记（apc:first-text） | 58.7 ms |
| First Paint | 64 ms |
| First Contentful Paint | 64 ms |
| DOMContentLoaded | 14.3 ms |
| load 事件 | 28 ms |
| 真实点击缩放处理器同步耗时 | 0.6 ms（比例 0.772 → 0.926） |

资源总量（Resource Timing，环回 HTTP 传输字节）：

| 类别 | 请求数 | 传输字节 |
| --- | ---: | ---: |
| document | 1 | 1.2 KB |
| js | 1 | 36.1 KB |
| css | 1 | 18.9 KB |
| archiveJson | 3 | 32.5 KB |
| tablePng | 0 | 0 B |
| other | 0 | 0 B |
| **合计** | **6** | **88.7 KB** |

**高精度表请求数：0（要求为 0）。**

## 场景 B：固定规模全量表工作负载（依次查看 8 张表）

- 全流程墙钟（打开页→8 张表全部解码完成）：1.09 s
- 首表呈现标记：69.6 ms；FCP：36 ms

| 栏 | 页索引 | 表号 | 到图可呈现墙钟 |
| --- | ---: | --- | ---: |
| left | 5 | 表 A-1 | 142 ms |
| left | 8 | 表 A-2 | 128 ms |
| left | 11 | 表 A-3 | 130 ms |
| left | 13 | 表 A-4 | 132 ms |
| right | 5 | 表 B-1 | 129 ms |
| right | 8 | 表 B-2 | 128 ms |
| right | 10 | 表 B-3 | 132 ms |
| right | 12 | 表 B-4 | 129 ms |

资源总量：

| 类别 | 请求数 | 传输字节 |
| --- | ---: | ---: |
| document | 1 | 1.2 KB |
| js | 1 | 36.1 KB |
| css | 1 | 18.9 KB |
| archiveJson | 3 | 32.5 KB |
| tablePng | 8 | 622.1 KB |
| other | 0 | 0 B |
| **合计** | **14** | **710.8 KB** |

关闭两栏后观察 3 秒：

| 指标 | 值 |
| --- | ---: |
| 窗口内新网络请求 | 0 |
| 关闭后新台账条目 | 0 |
| 活动下载 / 重试排队 | 0 / 0 |
| 残留 .pane DOM | 0 |
| 重开两栏新增表请求（Blob 缓存） | 0（8 → 8） |
| 再次关闭后活动 | 0 / 0 |

## 场景 C：慢下载在途时关闭两份档案

| 指标 | 值 |
| --- | ---: |
| 在途表请求 | 2 |
| 被中止请求 | 2 |
| 中止明细 cnc-t1.png | net::ERR_ABORTED |
| 中止明细 sa-t1.png | net::ERR_ABORTED |
| 关闭后发起的表请求 | 0 |
| 关闭后活动/重试 | 0 / 0 |

## 结构性断言

| 结果 | 断言 | 细节 |
| --- | --- | --- |
| ✅ | A1 纯正文路径高精度表请求数为 0 | 0 个 /tables/*.png 请求 |
| ✅ | A2 Resource Timing 中无 tablePng 类别 | 0 条 |
| ✅ | A3 首个输入呈现时间已采集且 < 2000ms | 30.3 ms |
| ✅ | A4 首文标记已采集 | 58.7 ms |
| ✅ | A5 真实点击缩放处理器同步生效 | 0.772 → 0.926 |
| ✅ | B1 8 张高精度表全部各请求一次且 200 | 8 requests |
| ✅ | B2 依次浏览全部 8 个表页且图片解码为 2600×1800 | left#5 表 A-1:142ms, left#8 表 A-2:128ms, left#11 表 A-3:130ms, left#13 表 A-4:132ms, right#5 表 B-1:129ms, right#8 表 B-2:128ms, right#10 表 B-3:132ms, right#12 表 B-4:129ms |
| ✅ | B3 表资源传输总量与固定夹具磁盘规模同量级（>0.5MB） | wire=622.1 KB disk=619.7 KB |
| ✅ | B4 首表呈现时间已采集 | 69.6 ms |
| ✅ | B5 关闭两栏后 3s 内无任何新网络请求 | 0 requests |
| ✅ | B6 关闭后台账活动归零 | {"a":0,"r":0} |
| ✅ | B7 关闭后无新台账条目、窗格 DOM 已卸载 | ledger+0, panes=0 |
| ✅ | B8 重开两栏恢复最后表页且零新表请求（Blob 缓存） | 8 → 8 |
| ✅ | B9 再次关闭后活动彻底归零 |  |
| ✅ | C1 两份档案的在途表请求均被中止 | 2/2 aborted: [{"file":"cnc-t1.png","failure":"net::ERR_ABORTED"},{"file":"sa-t1.png","failure":"net::ERR_ABORTED"}] |
| ✅ | C2 关闭后没有继续发起表请求 |  |
| ✅ | C3 关闭后活动与重试队列归零 |  |

---
由 `scripts/benchmark.mjs` 自动生成；原始数据见 `bench/results/latest.json`。
