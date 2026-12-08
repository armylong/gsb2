# 苹果分级折叠模式 — 真实 Chrome 测量报告

- 时间：2026-12-08T20:36:37.244Z
- 浏览器：Chrome/158.0.8127.108
- 站点：http://127.0.0.1:8123（窄屏 420px / 宽屏 1100px，断点 760px）
- 断言：**33/33 通过**

## 1. 冷启动请求与主线程对照

| 场景 | 请求总数 | 脚本 | 图片 | fetch | 例图相关请求 | 例图图片数 | 总体积(B) | 例图体积(B) | 长任务数 | 长任务(ms) | DOMContentLoaded(ms) | DOM 节点 | JS 堆(B) |
|---|--:|--:|--:|--:|---|--:|--:|--:|--:|--:|--:|--:|--:|
| index.html @420px | 7 | 5 | 0 | 0 | 1 | 0 | 1226 | 177 | 0 | 0 | 75.4 | 219 | 1189392 |
| legacy.html @420px | 18 | 5 | 10 | 1 | 12 | 10 | 3004 | 1955 | 0 | 0 | 32.8 | 831 | 1297852 |
| index.html @420px +打开抽屉 | 13 | 6 | 4 | 1 | 7 | 4 | 2221 | 1172 | 0 | 0 | 117.5 | 645 | 1604176 |
| index.html @1100px | 19 | 6 | 10 | 1 | 13 | 10 | 3181 | 2132 | 0 | 0 | 54.2 | 837 | 1320860 |
| legacy.html @1100px | 18 | 5 | 10 | 1 | 12 | 10 | 3004 | 1955 | 0 | 0 | 62.9 | 831 | 1298256 |

### 各场景实际请求清单
- **index.html @420px**
  - `/index.html`
  - `/css/app.css`
  - `/js/layout.js`
  - `/js/examples-loader.js`
  - `/js/sizing.js`
  - `/js/store.js`
  - `/js/grading-data.js`

- **legacy.html @420px**
  - `/legacy.html`
  - `/css/app.css`
  - `/js/legacy-boot.js`
  - `/js/sizing.js`
  - `/js/store.js`
  - `/js/examples.js`
  - `/js/grading-data.js`
  - `/data/annotations.json`
  - `/images/apple-a01.svg`
  - `/images/apple-a02.svg`
  - `/images/apple-a03.svg`
  - `/images/apple-a04.svg`
  - `/images/apple-a06.svg`
  - `/images/apple-a05.svg`
  - `/images/apple-a07.svg`
  - `/images/apple-a08.svg`
  - `/images/apple-a09.svg`
  - `/images/apple-a10.svg`

- **index.html @420px（打开抽屉）**
  - `/index.html`
  - `/css/app.css`
  - `/js/layout.js`
  - `/js/store.js`
  - `/js/sizing.js`
  - `/js/examples-loader.js`
  - `/js/grading-data.js`
  - `/js/examples.js`
  - `/data/annotations.json`
  - `/images/apple-a02.svg`
  - `/images/apple-a03.svg`
  - `/images/apple-a01.svg`
  - `/images/apple-a04.svg`

- **index.html @1100px**
  - `/index.html`
  - `/css/app.css`
  - `/js/layout.js`
  - `/js/store.js`
  - `/js/examples-loader.js`
  - `/js/sizing.js`
  - `/js/grading-data.js`
  - `/js/examples.js`
  - `/data/annotations.json`
  - `/images/apple-a03.svg`
  - `/images/apple-a01.svg`
  - `/images/apple-a02.svg`
  - `/images/apple-a05.svg`
  - `/images/apple-a04.svg`
  - `/images/apple-a06.svg`
  - `/images/apple-a08.svg`
  - `/images/apple-a07.svg`
  - `/images/apple-a09.svg`
  - `/images/apple-a10.svg`

- **legacy.html @1100px**
  - `/legacy.html`
  - `/css/app.css`
  - `/js/legacy-boot.js`
  - `/js/store.js`
  - `/js/sizing.js`
  - `/js/examples.js`
  - `/js/grading-data.js`
  - `/data/annotations.json`
  - `/images/apple-a01.svg`
  - `/images/apple-a02.svg`
  - `/images/apple-a03.svg`
  - `/images/apple-a04.svg`
  - `/images/apple-a05.svg`
  - `/images/apple-a06.svg`
  - `/images/apple-a07.svg`
  - `/images/apple-a08.svg`
  - `/images/apple-a09.svg`
  - `/images/apple-a10.svg`

## 2. 跨断点状态延续与单例

- ✅ 窄屏冷开分级区已挂载
- ✅ 窄屏冷开例图区未构建
- ✅ 窄屏冷开零例图相关请求 — /index.html, /css/app.css, /js/layout.js, /js/sizing.js, /js/examples-loader.js, /js/store.js, /js/grading-data.js
- ✅ 窄屏筛选写入共享 store
- ✅ 抽屉打开后例图构建
- ✅ 例图只显示筛选后的 2A 卡片 — cards=2
- ✅ 宽屏两区并列且各一份实例
- ✅ 宽屏筛选状态延续
- ✅ 宽屏例图仍按 2A 筛选 — cards=2
- ✅ 调窄后仍是各一份实例
- ✅ 调窄筛选仍为 2A
- ✅ 三次跨断点后仍各只有一份实例
- ✅ 跨断点后筛选仍为全部
- ✅ 例图滚动位置延续 — 120 -> 120
- ✅ examples.js 全程仅请求一次 — unique=1
- ✅ annotations.json 全程仅请求一次 — unique=1
- ✅ 10 张例图各请求一次且零重复 — unique=10, total=10
- ✅ 跨断点前后是同一个例图 DOM 节点

### 布局步骤中的 DOM 计数

| 步骤 | 分级面板 | 例图面板 | 卡片 | 图片 | 筛选 | 抽屉开 |
|---|--:|--:|--:|--:|---|--:|
| 窄屏冷开 | 1 | 0 | 0 | 0 | 全部 | false |
| 窄屏打开抽屉 | 1 | 1 | 2 | 2 | 2A | true |
| 调宽后（2A 筛选） | 1 | 1 | 2 | 2 | 2A | false |
| 再调窄（2A 筛选） | 1 | 1 | 2 | 2 | 2A | false |
| 三次跨断点后（全部） | 1 | 1 | 10 | 10 | 全部 | false |

全程请求：
- `/index.html`
- `/css/app.css`
- `/js/layout.js`
- `/js/sizing.js`
- `/js/examples-loader.js`
- `/js/store.js`
- `/js/grading-data.js`
- `/js/examples.js`
- `/data/annotations.json`
- `/images/apple-a06.svg`
- `/images/apple-a05.svg`
- `/images/apple-a07.svg`
- `/images/apple-a01.svg`
- `/images/apple-a03.svg`
- `/images/apple-a04.svg`
- `/images/apple-a08.svg`
- `/images/apple-a02.svg`
- `/images/apple-a09.svg`
- `/images/apple-a10.svg`

## 3. 失败与中断路径

- ✅ [A 宽屏模块404后重试] 失败时渲染错误 UI 与重试按钮
- ✅ [A 宽屏模块404后重试] 分级区不受模块失败影响仍可用
- ✅ [A 宽屏模块404后重试] 失败时无例图面板实例
- ✅ [A 宽屏模块404后重试] 重试后面板在宽屏网格就绪 — cards=10
- ✅ [A 宽屏模块404后重试] 首次 404 + 重试请求（带 cache-bust） — /js/examples.js , /js/examples.js?retry=1-1796762206538
- ✅ [B 窄屏加载中途调宽] 加载完成后例图落在宽屏网格
- ✅ [B 窄屏加载中途调宽] 面板只有一份实例
- ✅ [B 窄屏加载中途调宽] examples.js 在途复用仅一次请求 — count=1
- ✅ [B 窄屏加载中途调宽] annotations.json 仅一次请求 — count=1
- ✅ [B 窄屏加载中途调宽] examples:init 只执行一次 — runs=1
- ✅ [C 注释数据404后重试] 模块加载成功但数据失败，面板内出现错误盒
- ✅ [C 注释数据404后重试] 重试后 10 张卡片渲染 — cards=10
- ✅ [C 注释数据404后重试] annotations.json 共两次请求（失败+重试） — count=2
- ✅ [D 单图404局部容错] 其余 9 张卡片正常 — broken=1
- ✅ [D 单图404局部容错] 坏图保留 alt 文本

## 4. 截图

- new-narrow-cold: `/Users/zhangzelong/works/gsb2/tasks/49443/repo/reports/new-narrow-cold.png`
- new-narrow-drawer: `/Users/zhangzelong/works/gsb2/tasks/49443/repo/reports/new-narrow-drawer.png`
- new-wide: `/Users/zhangzelong/works/gsb2/tasks/49443/repo/reports/new-wide.png`
- legacy-narrow: `/Users/zhangzelong/works/gsb2/tasks/49443/repo/reports/legacy-narrow.png`

## 5. 窄屏冷开：旧模式"先构建再隐藏"的实际代价

| 指标（窄屏冷开，用户尚未点任何东西） | 新模式 | 旧模式 | 旧模式多付出 |
|---|--:|--:|--:|
| 网络请求数 | 7 | 18 | +11 |
| 传输体积 (B) | 1226 | 3004 | +1778 |
| 例图相关请求 | 1 | 12 | +11 |
| DOM 节点 | 219 | 831 | +612 |
| JS 堆 (B) | 1189392 | 1297852 | +108460 |

旧模式在窄屏冷开时，例图区虽被 CSS 隐藏，但 `examples.js` 已静态 import、
`annotations.json` 已 fetch、首屏图片已请求、对应 DOM 已构建——这些开销在用户点开抽屉前就已发生。
新模式下这些请求在网络面板中**完全不存在**，要到用户明确打开例图（窄屏）或进入宽屏时才出现。
