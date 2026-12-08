# 双入口小样 · 核对报告

乐器维护说明: 完整站(full) + 可嵌入维护提示(embed), 宿主演示页含单嵌入(demo-single)与双嵌入(demo-double)。

核对方式: `vite build` 后用真实浏览器(Playwright / Chromium)逐个打开四个入口, 抓取实际网络请求并做交互断言。数据见 `scripts/verify-results.json`。

## 1. 各入口实际请求清单(真实浏览器抓取)

### full — `/full.html`(9 个请求, 共 692.4 KiB)

| 类型 | 大小 | 资源 |
|---|---|---|
| document | 0.6 KiB | `/full.html` |
| stylesheet | 0.2 KiB | `/assets/HumidityBadge-CAtsHj1h.css` |
| stylesheet | 0.5 KiB | `/assets/full-CiBGa7Qa.css` |
| script | 1.2 KiB | `/assets/HumidityBadge-OyqVzfrV.js` |
| script | 2.2 KiB | `/assets/full-BW7gasuw.js` |
| script | 213.1 KiB | `/assets/vendor-DjsZe33h.js` |
| image | 156.9 KiB | `/assets/guitar-anatomy-0jxTa8SC.svg` |
| image | 158.8 KiB | `/assets/piano-action-D4bpb21N.svg` |
| image | 158.8 KiB | `/assets/wind-bore-Bercw67C.svg` |

交互断言: 3/3 通过
- ✅ 路由切换到钢琴章节并加载插图
- ✅ 路由切换到管乐章节
- ✅ 章节插图可见

### embed — `/embed.html`(7 个请求, 共 217.5 KiB)

| 类型 | 大小 | 资源 |
|---|---|---|
| document | 0.7 KiB | `/embed.html` |
| script | 0.1 KiB | `/assets/embed-B26jeLQ6.js` |
| stylesheet | 0.2 KiB | `/assets/HumidityBadge-CAtsHj1h.css` |
| stylesheet | 0.6 KiB | `/assets/widget-DYDXmJ8c.css` |
| script | 1.2 KiB | `/assets/HumidityBadge-OyqVzfrV.js` |
| script | 1.5 KiB | `/assets/widget-Do07PjS6.js` |
| script | 213.1 KiB | `/assets/vendor-DjsZe33h.js` |

交互断言: 1/1 通过
- ✅ 渲染一条提示卡片

### demo-single — `/demo-single.html`(7 个请求, 共 217.7 KiB)

| 类型 | 大小 | 资源 |
|---|---|---|
| document | 0.9 KiB | `/demo-single.html` |
| script | 0.1 KiB | `/assets/demo-single-BteXrpXq.js` |
| stylesheet | 0.2 KiB | `/assets/HumidityBadge-CAtsHj1h.css` |
| stylesheet | 0.6 KiB | `/assets/widget-DYDXmJ8c.css` |
| script | 1.2 KiB | `/assets/HumidityBadge-OyqVzfrV.js` |
| script | 1.5 KiB | `/assets/widget-Do07PjS6.js` |
| script | 213.1 KiB | `/assets/vendor-DjsZe33h.js` |

交互断言: 2/2 通过
- ✅ 宿主内容存在
- ✅ 渲染一条提示卡片

### demo-double — `/demo-double.html`(7 个请求, 共 218.6 KiB)

| 类型 | 大小 | 资源 |
|---|---|---|
| document | 0.7 KiB | `/demo-double.html` |
| script | 1.2 KiB | `/assets/demo-double-D2YufigX.js` |
| stylesheet | 0.2 KiB | `/assets/HumidityBadge-CAtsHj1h.css` |
| stylesheet | 0.6 KiB | `/assets/widget-DYDXmJ8c.css` |
| script | 1.2 KiB | `/assets/HumidityBadge-OyqVzfrV.js` |
| script | 1.5 KiB | `/assets/widget-Do07PjS6.js` |
| script | 213.1 KiB | `/assets/vendor-DjsZe33h.js` |

交互断言: 5/5 通过
- ✅ 渲染两条提示卡片
- ✅ 两个实例内容独立(维护提示 · 湿度 / 维护提示 · 琴弦)
- ✅ 实例计数独立(实例1=知道了 (2), 实例2=知道了 (1))
- ✅ 宿主已切换到页面 B
- ✅ 宿主切换后实例1状态保留

## 2. 构建文件核对(dist)

| 构建产物 | 大小 | 归属 |
|---|---|---|
| `HumidityBadge-CAtsHj1h.css` | 0.2 KiB | **共用(full / embed / demo-single / demo-double)** |
| `full-CiBGa7Qa.css` | 0.5 KiB | 仅 full |
| `HumidityBadge-OyqVzfrV.js` | 1.2 KiB | **共用(full / embed / demo-single / demo-double)** |
| `full-BW7gasuw.js` | 2.2 KiB | 仅 full |
| `vendor-DjsZe33h.js` | 213.1 KiB | **共用(full / embed / demo-single / demo-double)** |
| `guitar-anatomy-0jxTa8SC.svg` | 156.9 KiB | 仅 full |
| `piano-action-D4bpb21N.svg` | 158.8 KiB | 仅 full |
| `wind-bore-Bercw67C.svg` | 158.8 KiB | 仅 full |
| `embed-B26jeLQ6.js` | 0.1 KiB | 仅 embed |
| `widget-DYDXmJ8c.css` | 0.6 KiB | **共用(embed / demo-single / demo-double)** |
| `widget-Do07PjS6.js` | 1.5 KiB | **共用(embed / demo-single / demo-double)** |
| `demo-single-BteXrpXq.js` | 0.1 KiB | 仅 demo-single |
| `demo-double-D2YufigX.js` | 1.2 KiB | 仅 demo-double |

构建 manifest 关键条目(`dist/.vite/manifest.json`):

```json
{"_widget-DYDXmJ8c.css":{"file":"assets/widget-DYDXmJ8c.css"}}
{"_widget-Do07PjS6.js":{"file":"assets/widget-Do07PjS6.js","imports":["_vendor-DjsZe33h.js","_HumidityBadge-OyqVzfrV.js"],"css":["assets/widget-DYDXmJ8c.css"]}}
{"demo-double.html":{"file":"assets/demo-double-D2YufigX.js","imports":["_HumidityBadge-OyqVzfrV.js","_vendor-DjsZe33h.js","_widget-Do07PjS6.js"]}}
{"demo-single.html":{"file":"assets/demo-single-BteXrpXq.js","imports":["_HumidityBadge-OyqVzfrV.js","_widget-Do07PjS6.js"]}}
{"embed.html":{"file":"assets/embed-B26jeLQ6.js","imports":["_HumidityBadge-OyqVzfrV.js","_widget-Do07PjS6.js"]}}
{"full.html":{"file":"assets/full-BW7gasuw.js","imports":["_HumidityBadge-OyqVzfrV.js","_vendor-DjsZe33h.js"],"css":["assets/full-CiBGa7Qa.css"]}}
```

## 3. 隔离性核对

- **完整站专属代码不外泄**: 路由(`src/full/router.js`)、章节数据与大图(`src/full/assets/*.svg`, 三张共约 475 KiB)只出现在 `full-*.js` 与 SVG 资源中; embed / demo-single / demo-double 的请求清单里**没有任何** `full-*.js` 或 `.svg` 请求。
- **样式各自范围**: 全部样式走 CSS Modules, 构建产物中类名带哈希(如 `_card_`, `_shell_` 加哈希后缀), 嵌入卡片样式不会作用于宿主页面元素, 两个实例之间也不存在样式串扰。
- **实例状态独立**: 每个嵌入实例挂在独立 React root 上(`mountTip` 每次调用 `createRoot`); 双嵌入页实测实例 1 计数 2 / 实例 2 计数 1, 宿主切换页面后实例状态保留。

## 4. 共用成本(同页第二实例不重复计费)

以下资源被多个入口/实例共用, 构建期只产出一份, 浏览器同页只请求一次:

| 共用资源 | 大小 | 说明 |
|---|---|---|
| `HumidityBadge-CAtsHj1h.css` | 0.2 KiB | 共用业务模块(湿度逻辑 + 徽标组件) |
| `HumidityBadge-OyqVzfrV.js` | 1.2 KiB | 共用业务模块(湿度逻辑 + 徽标组件) |
| `vendor-DjsZe33h.js` | 213.1 KiB | react / react-dom 运行时(manualChunks 拆分) |
| `widget-DYDXmJ8c.css` | 0.6 KiB | 嵌入组件本体(mountTip / TipCard / 提示数据) |
| `widget-Do07PjS6.js` | 1.5 KiB | 嵌入组件本体(mountTip / TipCard / 提示数据) |

双嵌入页(demo-double)实测: 两个实例并排挂载, 上述共用资源各请求 **1 次**(共 5 个共享请求, 无重复); 相比单嵌入页, 第二个实例的边际成本为 **0 个额外请求**。

双嵌入页实际请求中的共用资源:

- `/assets/HumidityBadge-CAtsHj1h.css` ×1
- `/assets/widget-DYDXmJ8c.css` ×1
- `/assets/HumidityBadge-OyqVzfrV.js` ×1
- `/assets/widget-Do07PjS6.js` ×1
- `/assets/vendor-DjsZe33h.js` ×1
