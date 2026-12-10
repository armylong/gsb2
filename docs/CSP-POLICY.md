# 严格 CSP 策略说明与冲突对照

本工程对**所有响应**（HTML / JS / CSS / API / 404）下发同一套 Content-Security-Policy，
策略中没有任何放宽项（无 `'unsafe-inline'`、无 `'unsafe-eval'`、无 `'unsafe-hashes'`、无通配源、无外部主机白名单）。

## 策略原文

```http
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'none'; report-uri /csp/report
```

| 指令 | 取值 | 作用与本工程对应能力 |
| --- | --- | --- |
| `default-src` | `'none'` | 兜底：未显式授权的资源类型一律禁止 |
| `script-src` | `'self'` | 仅允许同源外部脚本：`/app/assets/main.js`、审计台、门户脚本、esbuild 分包 `chunks/*.js` 与动态 `import()` 同源 chunk |
| `style-src` | `'self'` | 仅允许同源外部 CSS：`main.css` / `audit.css` / `portal.css`；打印版式用 `body[data-print-layout]` + `@media print` 切换 |
| `img-src` | `'self'` | 仅同源图片（favicon.svg、内联 SVG 图标）；演练图片信标与老旧版跨源 logo 被拦 |
| `font-src` | `'self'` | 不加载任何外部字体，使用系统字体栈 |
| `connect-src` | `'self'` | 仅同源 fetch：`/api/csp-reports*`、`/api/csp/policy`、`/api/probe`；演练外联与老旧遥测被拦 |
| `base-uri` | `'none'` | 禁止 `<base>` 篡改相对路径基准 |
| `object-src` | `'none'` | 禁止插件 / Flash 等对象 |
| `form-action` | `'self'` | 表单提交仅同源（本应用无传统表单提交） |
| `frame-ancestors` | `'none'` | 禁止被任意页面 iframe 嵌入（与 `X-Frame-Options: DENY` 双保险） |
| `report-uri` | `/csp/report` | 浏览器把每条拦截以 `application/csp-report` POST 到本地服务 |

附带安全响应头：`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、
`Referrer-Policy: no-referrer`、`Permissions-Policy: accelerometer=(), camera=(), geolocation=(), gyroscope=(), microphone=(), usb=()`、
`Cross-Origin-Resource-Policy: same-origin`。

> 说明：脚本通过 CSSOM（`element.style.width = ...`）设置样式不属于 `style-src` 管辖的内联样式
> （后者指 HTML `style=""` 属性与 `<style>` 元素），不会产生 CSP 违规；合规版统计条形图使用该方式。
> 所有动态文本均经 `textContent` 渲染，不使用 `innerHTML`。

## 浏览器实际上报字段与冲突族判定

2026-12 在 Playwright 自带 Chromium（Chrome for Testing 1255 内核）实测，Chrome 会下发 CSP3 粒度指令，
`shared/csp-policy.ts` 的分类器据此精确归类：

| 冲突族 | `effective-directive` | `blocked-uri` | 典型来源 |
| --- | --- | --- | --- |
| `inline-script` 内联脚本 | `script-src-elem`（或 `script-src`） | `inline` | 无 `src` 的 `<script>`、动态插入的内联脚本节点 |
| `inline-event-handler` 内联事件 | `script-src-attr` | `inline` | `onclick="..."` 属性、`setAttribute('onclick', ...)` |
| `unsafe-eval` 动态求值 | `script-src` | `eval` | `eval()`、`new Function()`、字符串首参 `setTimeout` |
| `inline-style` 内联样式 | `style-src-elem` / `style-src-attr` | `inline` | `<style>` 块、`style=""` 属性、动态注入的 style 节点 |
| `unauthorized-script` 未授权脚本 | `script-src-elem` / `script-src` | 完整 URL | 跨源 `<script src>`、动态 `script.src = 跨源` |
| `unauthorized-connection` 违规外联 | `connect-src` / `img-src` 等 | 完整 URL | 跨源 fetch/XHR/sendBeacon、图片信标 |
| `unauthorized-resource` 其他资源 | `style-src-elem` 等 | 完整 URL | 跨源样式表 / 字体 / 框架等 |

原始报告原样保存在 `.runtime/audit/events.jsonl`（事件类型 `report`），分类结果、位置、指令与
演练探针关联一并进入审计记录。

## 演练探针关联

页面侧在发起受控动作前先 `POST /api/probe`（场景名与冲突族一一对应）。服务端在报告入库时：

1. 先按上表对 CSP 原始字段做**无关联分类**（浏览器证据优先）；
2. 仅当存在「同文档 + 15 秒时间窗 + 冲突族兼容」的未匹配探针时才关联，
   并把 `scenarioLabel` 写入记录（例如「合规页演练：eval 动态求值」）；
3. 不兼容的探针不会覆盖原始分类——避免多个动作的报告/探针 FIFO 串味。

## 如何手工验证响应头

```bash
npm run serve &
curl -sI http://127.0.0.1:8080/app/ | grep -i content-security-policy
curl -sI http://127.0.0.1:8080/legacy/ | grep -i content-security-policy   # 与 /app/ 完全一致
```

或在浏览器 DevTools → Network → 任一文档响应头中查看；门户首页也会通过 `/api/csp/policy` 回显完整策略。
