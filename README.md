# 公共图书馆双语闭馆公告（字体位移治理样例）

Vue 3 + Vite 的单页公告：中英两版闭馆通知（标题 / 发布时间 / 正文 / 跳转按钮），
演示并治理"标题 Web 字体下载完成后，把下面的发布时间和按钮往下顶"的问题。

## 快速开始

```bash
npm install
npm run fonts     # 生成测试字体（需 python3 + fonttools + brotli，见下）
npm run dev       # http://localhost:5173
```

- 处理后（默认）：http://localhost:5173/
- 处理前（复现问题）：http://localhost:5173/?fix=0
- 直接以中文进入：http://localhost:5173/?lang=zh
- 手机窄屏：DevTools 设备模拟 390px 或更窄（≤360px 有换行样例样式）

## 复测（真实 Chrome + 慢网）

```bash
npm run dev          # 先启动 dev server（另一个终端）
npm run measure      # 真实 Chrome 跑 处理前/处理后/竞态 三个场景
```

结果写在 `measurements/`：`report.md`（对比表）、`fix-0.json` / `fix-1.json` /
`race.json`（字体请求、FCP、字体换上时刻、公告元素 y 坐标时间线，
记录里带 `article.notice-card > ...` 选择器可定位到公告元素）。

测量条件两跑一致：视口 390×844@2x，网络 延迟 400ms / 下行 50KB/s；
dev server 另对 `/fonts/*` 加固定延迟（`FONT_DELAY_MS`，默认 1200ms）
模拟"首次访问字体被拖慢"。

## 测试字体（本地生成，可复测）

```bash
python3 -m venv .venv && .venv/bin/pip install fonttools brotli
.venv/bin/python scripts/make-fonts.py
```

脚本从 macOS 系统字体子集化出两个几 KB 的 woff2（只含标题字符），
并故意放大行高指标模拟"行框比系统回退字体高很多"的标题字体；
同时把真实指标写进 `src/styles/generated/*-fallback.css`，
生成度量匹配的回退字体（`local()` + `ascent/descent-override`）。
注意：Chrome 的 `local()` 要填 PostScript 名（如 `PingFangSC-Regular`）。

## 实现要点

| 需求 | 做法 |
|---|---|
| 英文入口只带英文资源 | `notice-en.css` 静态引入；`notice-zh.css` 切中文时才动态 `import()`（独立 chunk），`src/fonts.js` 用 `loadedLocales` 记录，回切不重复请求 |
| 慢网下正文可读 | 正文一律系统字体；标题 `font-display: swap` |
| 按钮位置稳定 | 标题 `line-height: normal`；回退槽位用度量匹配字体，换字体时行框高度不变 |
| 晚到字体不改当前公告 | 字体/样式按 `html[data-locale]` 作用域生效 + 切换代际号（`switchToken`），过期结果不落地 |

## 最近一次测量（Chrome 158，慢网）

| 字体换上瞬间的挪动 | 处理前 | 处理后 |
|---|---|---|
| 英文标题（发布时间/按钮） | 72px | 0px |
| 中文标题（发布时间/按钮） | 116px | 0px |

字体请求：两种模式下 `notice-en.woff2`、`notice-zh.woff2` 各 1 次（含回切）；
竞态场景（切中文立刻切回英文、中文字体晚到）当前公告 0px 位移。
完整数据见 `measurements/report.md`。
