# 故意损坏发布样例 · 故障访问路径诊断

生成时间：2026/12/9 01:43:23

## 结论

损坏样例 `samples/broken-release/` 本意模拟「档案网站一层子目录」部署，挂载前缀为 `/archive/flora/`。其首页与分类深链接的首屏资源（HTML、base.css、app.js、分类插图）全部使用带前缀的地址，因此**首页看起来正常**；但分类页按需加载器把图解/测量脚本写成了**站点根绝对路径**，点击功能时浏览器请求越过挂载前缀，被仅挂载子目录的服务器以 404 拒绝，按需模块加载失败。

## 注入的故障（构建后人工/脚本注入记录）

注入文件：`assets/js/app.js`；预期挂载：`/archive/flora/`

| 功能 | 改动前（正确） | 改动后（损坏） | 错误请求路径 | 正确请求路径 |
|---|---|---|---|---|
| diagram | `url = asset('assets/js/diagram.js');` | `url = '/assets/js/diagram.js';` | `/assets/js/diagram.js` | `/archive/flora/assets/js/diagram.js` |
| measure | `url = asset('assets/js/measure.js');` | `url = '/assets/js/measure.js';` | `/assets/js/measure.js` | `/archive/flora/assets/js/measure.js` |

## 浏览器实测证据链（检查器自动采集）

### 图解（diagram 按需脚本）（场景 B3-broken-diagram-wrong-path）

访问路径链：

1. 在真实浏览器打开分类深链接 http://127.0.0.1:8790/archive/flora/categories/fern/（B2 已验证刷新正常）
2. 点击标本 fern-01 的「查看图解」按钮（app.js 的 openFeature）
3. app.js 计算按需脚本地址：/assets/js/diagram.js（故障注入把 asset('assets/js/diagram.js') 替换成了硬编码 '/assets/js/diagram.js'，未拼接 window.FLORA_BASE=/archive/flora/）
4. 浏览器动态 import 解析为完整请求 http://127.0.0.1:8790/assets/js/diagram.js
5. 该服务器只把 /archive/flora/ 映射到 samples/broken-release，前缀外路径返回 404（实测状态 404）
6. 动态模块加载被 reject，app.js catch 后在面板显示「按需资源加载失败」与错误地址
7. 对照：同一文件的正确地址 http://127.0.0.1:8790/archive/flora/assets/js/diagram.js 实测 HTTP 200

| 关键请求 | 完整地址 | 结果 |
|---|---|---|
| 错误的按需脚本请求 | `http://127.0.0.1:8790/assets/js/diagram.js` | HTTP 404（未找到文件） |
| 检查器对照探活（正确前缀） | `http://127.0.0.1:8790/archive/flora/assets/js/diagram.js` | HTTP 200 |

控制台证据：
- `[flora:lazy] feature=diagram url=/assets/js/diagram.js dynamic import()`
- `[flora:lazy] feature=diagram FAILED url=/assets/js/diagram.js TypeError: Failed to fetch dynamically imported module: http://127.0.0.1:8790/assets/js/diagram.js`

截图：[shots/broken-sub-B3-broken-diagram-wrong-path-error.png](shots/broken-sub-B3-broken-diagram-wrong-path-error.png)

### 测量工具（measure 按需脚本）（场景 B4-broken-measure-wrong-path）

访问路径链：

1. 仍在分类深链接 http://127.0.0.1:8790/archive/flora/categories/fern/ 页面
2. 点击标本 fern-01 的「测量工具」按钮
3. app.js 得到硬编码地址 /assets/js/measure.js（同样丢失 /archive/flora/ 前缀）
4. 浏览器请求 http://127.0.0.1:8790/assets/js/measure.js → HTTP 404
5. measure.js / tool.css / measure-presets.json 均未开始加载，工具面板显示错误
6. 对照正确地址 http://127.0.0.1:8790/archive/flora/assets/js/measure.js → HTTP 200

| 关键请求 | 完整地址 | 结果 |
|---|---|---|
| 错误的按需脚本请求 | `http://127.0.0.1:8790/assets/js/measure.js` | HTTP 404（未找到文件） |
| 检查器对照探活（正确前缀） | `http://127.0.0.1:8790/archive/flora/assets/js/measure.js` | HTTP 200 |

控制台证据：
- `[flora:lazy] feature=measure url=/assets/js/measure.js dynamic import()`
- `[flora:lazy] feature=measure FAILED url=/assets/js/measure.js TypeError: Failed to fetch dynamically imported module: http://127.0.0.1:8790/assets/js/measure.js`

截图：[shots/broken-sub-B4-broken-measure-wrong-path-error.png](shots/broken-sub-B4-broken-measure-wrong-path-error.png)

## 修复约定（好版本如何避免）

1. 构建时用 `--base=/` 或 `--base=/flora/`（任意一层子目录均可）生成所有 HTML 前缀与 `window.FLORA_BASE`。
2. 所有按需资源——动态 `import()` 的脚本、注入的 CSS、`fetch` 的 JSON、`<img>` 例图——统一经 `src/assets/js/base.js` 的 `asset("assets/...")` 解析，禁止硬编码 `"/assets/..."`。
3. 模块间相对导入（如 `./base.js`、`./diagram-render.js`）天然随模块 URL 走，子目录安全。
4. 交付前运行 `npm run verify`：好版本在根与子目录两种挂载下，首次访问、深链接刷新、图解/测量交互必须全部 ✅；损坏样例应被报告明确指出错误路径。
