# 验证报告（真实浏览器 E2E）

- 时间：2026-12-10
- 环境：macOS（Darwin 27 / arm64）、Node v22.23.5、Playwright 1.65.2 内置 Chromium 1255（Google Chrome for Testing，真实浏览器内核，headless）
- 命令：`npm run test:e2e`（自动 `npm run build`，并由 Playwright 拉起 `vite preview` :4173 与攻击者静态服务器 :4179）
- 结果：**54 passed（约 24s），exit 0**；`npm run typecheck`（strict）与 `npm run build` 均通过；截图巡检页面 `pageerror` 为 0。

## 套件构成

| 规格 | 用例数 | 覆盖 |
| --- | --- | --- |
| `tests/e2e/secure-defense.spec.ts` | 39 | 30 个 URL 向量逐一真实导航矩阵（P/N/F/Q）、关键键名/危险内容留痕断言、73 语料一键全量（每条留痕、零 exploited、标记全零、原型干净、角色恒 clerk）、演练台 8 分组 73 行渲染、真实 window listener 伪造 origin/越权补丁拒绝、`demoNavigate` 拦截 javascript:、真实跨源 :4179 弹窗消息拒绝、子窗体 `next=javascript:` 取消 |
| `tests/e2e/legit-flow.spec.ts` | 8 | 中文/品类查询计数、S003 特殊符号备注 `textContent` 逐字相等且零注入节点、`escapeHtml` 编码器单测、分享链接新页面往返无损、`#/stall/S007` hash 路由（含 hashchange）、iframe 上下行同步（含特殊符号）、独立弹窗同步、推送按钮无页面异常 |
| `tests/e2e/vuln-chain.spec.ts` | 7 | P04 实测 `Object.prototype.allowAnyOrigin==='true'` + 伪造消息提权 admin；URL note XSS 标记真实执行；`javascript:` 跳转真实执行；链路 A/B/C UI 回放均裁决打通（含 alert 对话框）；N02 把 :4179 加入白名单后**真实跨源弹窗攻击**越权成功 |

合计 54 个 Playwright 测试；应用内对抗语料 73 项（70 恶意向量 + 3 合法对照，编号 P01–P14 / N01–N09 / F01–F05 / D01–D10 / X01–X15 / Q01–Q02 / M01–M04 / G01–G14）。

## 安全模式四条零的断言方式

1. **零脚本执行**：每个 XSS/nav 向量携带唯一 `window.__*__` 标记，URL 矩阵逐向量断言标记为 falsy；全量演练后对全部语料标记统一扫描；并断言价签备注容器内无 `img/script/svg` 子节点。
2. **对象原型零污染**：每次导航后扫描 `Object.getOwnPropertyNames(Object.prototype)` 中匹配 `polluted|isAdmin|allowAnyOrigin|allowCross|pwn|evil` 的键，期望空数组；语料标记中 `target:'proto'` 的键逐一断言。
3. **权限状态零篡改**：`[data-role-badge]` 恒为「店员」、`[data-admin-entry]` 恒 disabled、`__DEMO__.getState().role==='clerk'` 且 `adminUnlocked===false`；攻击后 S001 价格保持 2.5。
4. **跨窗体来源零绕过**：7 种伪造 origin 合成事件 + 真实 `MessageEvent` 派发 + 真实 :4179 跨源弹窗三种路径，均断言产生 `category:'origin'` 的 rejected 记录且状态不变。

## 复现方式

```bash
npm install
npm run build
npm run test:secure   # 安全模式验收（39）
npm run test:legit    # 正常业务无损（8）
npm run test:vuln     # 漏洞对照复现（7）
npm run test:e2e      # 全部 54
```

人工演示：`npm run demo`（Vite dev :5173 + 攻击者站 :4179），默认安全模式；右上角切「漏洞对照模式」后在「组合链路」逐链回放。

> 环境备注：本机为多任务并行的评测工作区，其它任务目录可能同时占用 4173/4179 端口。若遇到 `ERR_CONNECTION_REFUSED` 或端口占用，先确认端口空闲（`lsof -nP -iTCP:4173 -iTCP:4179`）再运行；Playwright 配置在 `reuseExistingServer` 下会复用已在运行的服务，标准 `npm run test:e2e` 会自行拉起并回收两个 webServer。
