# 懒加载 vs 全量立即加载 · 真实 Chrome 测量摘要

- Chrome: /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
- 视口: 1280x900 @DPR1；滚动时长 3000ms（rAF 线性滚到底），每 run 独立 user-data-dir 与独立 server（无缓存、flaky 计数重置），图片注入 120ms 固定延迟模拟真实网络
- 场景: 浅览 → 展开 batch-a（96 张，含永久 404 缺图与前两次 500 的抖动图）→ 快速纵向滚到底 → 停 1.8s

## 0. 结论速览（怎么读这份数据）

- **请求层面差异最大**：展开后、还没滚动时，全量立即版已发起 92 张图片请求，懒加载只发起 31 张，少取 **61 张**；这部分在懒加载下推迟到滚动中才按需发起。
- **“取了”不等于“解码”**：Chrome 只对真正要上屏绘制的图做位图解码，离屏图片即使 `<img>` 已拿到数据也不会解码。证据——全量立即版滚动前请求了 92 张，但滚动前 Decode Image 只有 22 次；两版最终解码事件数因此接近。
- **懒加载的收益主要是网络/带宽与主线程并发压力，而非解码总次数**：解码都被推迟到滚动期、按进入视口即时发生；配合固定宽高比骨架，CLS 维持在 0.0058（接近 0，卡片加载前后不位移）。
- 若图片更大、网络更慢或批次更长，滚动期的解码/绘制与长任务差异会进一步放大；本小样图片较小（约 1–2KB/张），帧间隔两版都稳定在 ~16.6ms（60fps），属预期。

## 1. 浅览入口（展开前）实际发出的请求

### 脚本（两版相同，批次视图代码展开时才动态 import）
- `/js/main.js`
- `/js/store.js`
- `/js/overview.js`
- `/js/debug.js`
- `/js/hud.js`
- `/js/photo-card.js`
- `/js/lazy-loader.js`

### 图片（仅各批次封面中进入视口的部分）
- `/samples/batch-a/000.png`
- `/samples/batch-a/001.png`
- `/samples/batch-a/002.png`
- `/samples/batch-a/003.png`
- `/samples/batch-b/000.png`
- `/samples/batch-b/001.png`
- `/samples/batch-b/002.png`
- `/samples/batch-b/003.png`

### 其他
- /?strategy=lazy [Document]
- /styles.css [Stylesheet]
- /data/manifest.json [Fetch]
- /favicon.ico [Other]

## 2. 网络：图片请求按阶段计数

| 指标 | 懒加载 | 全量立即 |
|---|---|---|
| 展开前（浅览封面） | 8 | 8 |
| 展开后、滚动前 | 31 | 92 |
| 滚动中 | 61 | 0 |
| 停下后 | 0 | 0 |
| 去重图片路径总数 | 100 | 100 |
| 图片传输字节 | 382282 | 382282 |
| 404 路径 | 5 | 5 |
| 500 路径 | 8 | 8 |
| 发生重试的路径 | 0 | 0 |

## 3. 图像解码（Chrome trace: Decode Image / ImageDecodeTask）

| 指标 | 懒加载 | 全量立即 |
|---|---|---|
| Decode Image 事件数 | 87 | 87 |
| ImageDecodeTask 事件数 | 87 | 87 |
| 解码总耗时 ms | 8.5 | 6.7 |
| 滚动前已请求图片数（对照） | 39 | 100 |
| 滚动开始前解码事件 | 22 | 22 |
| 滚动中及停下后解码事件 | 65 | 65 |
| 各阶段解码事件（entry/expand/scroll/after） | 8 / 14 / 65 / 0 | 8 / 14 / 65 / 0 |
| 各阶段解码 ms | 1.1 / 1.4 / 6 / 0 | 0.8 / 1 / 5 / 0 |

> 注意“滚动前已请求图片数”远大于“滚动前解码事件”：离屏图片被下载但不解码，这正是“取了但没显示”的底层原因。Chrome 的 “Decode Image” trace 事件只带 imageType、不带图片 URL，无法逐张归因，因此解码按阶段汇总；逐张请求/显示状态见下节四分类与 JSON 明细。

## 4. 滚动帧与布局稳定性

| 指标 | 懒加载 | 全量立即 |
|---|---|---|
| 滚动窗口内 DrawFrame | 192 | 192 |
| DroppedFrame 事件 | 2 | 2 |
| 帧间隔 p50 ms | 16.7 | 16.7 |
| 帧间隔 p95 ms | 18.9 | 18.6 |
| 最大帧间隔 ms | 19.6 | 19.9 |
| 长任务数（>50ms） | 0 | 0 |
| 长任务总耗时 ms | 0 | 0 |
| 累计布局偏移 CLS | 0.0058 | 0.0065 |

## 5. 终态图片四分类（区分“没取到”与“取了没显示”）

### 滚动开始前（最能体现懒加载省下的请求）

| 分类 | 懒加载 | 全量立即 |
|---|---|---|
| 没取到（从未 startLoad / 无请求） | 61 | 0 |
| 取了但没显示（预取窗口内、未进视口） | 20 | 81 |
| 已显示但仍在加载/失败 | 1 | 1 |
| 已显示且已加载完成 | 14 | 14 |

### 滚动停下后（终态）

| 分类 | 懒加载 | 全量立即 |
|---|---|---|
| 没取到（从未 startLoad / 无请求） | 0 | 0 |
| 取了但没显示（未进视口） | 0 | 0 |
| 已显示但仍在加载/失败 | 13 | 13 |
| 已显示且已加载完成 | 83 | 83 |
| 终态 error 卡 | 13 | 13 |

> 各分类的具体 photo id 见 lazy.json / eager.json 的 classification 与 preScrollClassification 字段。

## 6. 重试与换批次竞态

- PASS flaky 卡首次加载进入 error 态（{"id":"batch-a-10","seq":23,"state":"error","started":true,"displayed":true,"mode":"lazy","token":1}）
- PASS flaky 卡第一次重试仍失败（第 2 次请求 500）（{"id":"batch-a-10","seq":23,"state":"error","started":true,"displayed":true,"mode":"lazy","token":1}）
- PASS flaky 卡第二次重试成功（{"id":"batch-a-10","seq":23,"state":"loaded","started":true,"displayed":true,"mode":"lazy","token":1}）
- PASS missing 卡重试后保持 error 态（{"id":"batch-a-16","seq":29,"state":"error","started":true,"displayed":true,"mode":"lazy","token":1}）
- PASS 换批次后 DOM 中只剩当前批次卡片（count=72）
- PASS 至少一条过期回调被丢弃（stale:drop）（1 events）
- PASS 当前批次卡片未被旧批次结果污染
