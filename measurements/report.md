# 公告字体位移测量报告

- 视口: 390×844 @2x（两跑一致）
- 网络: 延迟 400ms, 下行 50KB/s, 上行 20KB/s（两跑一致；dev server 另对 /fonts/* 加固定延迟，见 vite.config.js）
- Chrome: Chrome/158.0.8127.108
- 时间: 2026-12-08T16:36:05.839Z

## 首次访问（英文入口，慢网，字体被拖慢）

| 指标 | 处理前 fix=0 | 处理后 fix=1 |
|---|---|---|
| 正文可读（FCP） | 31232ms | 31236ms |
| 标题字体换上 | 32703.4ms | 32698.4ms |
| 字体换上瞬间：发布时间挪动 | 72px | 0px |
| 字体换上瞬间：按钮挪动 | 72px | 0px |

## 切换到中文（首次取中文样式与字体）

| 指标 | 处理前 fix=0 | 处理后 fix=1 |
|---|---|---|
| 中文字体换上 | 35279.2ms | 35278.8ms |
| 字体换上瞬间：发布时间挪动 | 116px | 0px |
| 字体换上瞬间：按钮挪动 | 116px | 0px |
| 全程 CLS | 0.2812 | 0.2232 |

## 字体请求次数（含回切，不应重复请求）

| 字体 | 处理前 fix=0 | 处理后 fix=1 |
|---|---|---|
| /fonts/notice-en.woff2 | 1 | 1 |
| /fonts/notice-zh.woff2 | 1 | 1 |

## 竞态验证（切中文立刻切回英文，中文字体晚到）

- 晚到后当前语言仍是英文: 是
- 晚到窗口内发布时间位移: 0px，按钮位移: 0px

## 位移来源元素（首次访问阶段，可定位到公告元素）

- 处理前: div#app > main.page > article.notice-card > p.notice-body[data-metric="notice-body"] ; div#app > main.page > article.notice-card > a.notice-cta[data-metric="notice-cta"] ; div#app > main.page > article.notice-card > p.notice-time[data-metric="notice-time"]
- 处理后: 无

公告元素选择器: div#app > main.page > article.notice-card > h1.notice-title[data-metric="notice-title"] ; div#app > main.page > article.notice-card > p.notice-time[data-metric="notice-time"] ; div#app > main.page > article.notice-card > p.notice-body[data-metric="notice-body"] ; div#app > main.page > article.notice-card > a.notice-cta[data-metric="notice-cta"]

详细数据见 fix-0.json / fix-1.json / race.json（含每个公告元素的 y 坐标时间线与阶段打点）。
