# 拆包闪动验证 · 摘要

- 运行：`2026-12-08T21-44-54` ｜ 分析时间：2026-12-08T21:45:27.927Z
- 总体判定：**PASS**（12/12 通过）

## 判定项
- ✅ **[desktop] split-bad 必须复现中途布局跳动** — 流程区文档位置最大跳变 426px；FCP 后可见 CLS=0.152（1 次）；挂载 t=1632ms
- ✅ **[desktop] baseline 首屏无可见布局位移** — 流程区文档位置跳变 0px；FCP 后可见 CLS=0（首帧前记账 CLS=0，阈值 4px / 0.02）
- ✅ **[desktop] split-fixed 首屏无可见布局位移** — 流程区文档位置跳变 0px；FCP 后可见 CLS=0（首帧前记账 CLS=0，阈值 4px / 0.02）
- ✅ **[narrow] split-bad 必须复现中途布局跳动** — 流程区文档位置最大跳变 666px；FCP 后可见 CLS=0.432（1 次）；挂载 t=1628ms
- ✅ **[narrow] baseline 首屏无可见布局位移** — 流程区文档位置跳变 0px；FCP 后可见 CLS=0（首帧前记账 CLS=0.432，阈值 4px / 0.02）
- ✅ **[narrow] split-fixed 首屏无可见布局位移** — 流程区文档位置跳变 0px；FCP 后可见 CLS=0（首帧前记账 CLS=0，阈值 4px / 0.02）
- ✅ **[desktop] 终态截图一致：baseline vs split-bad** — 像素差异 0/1024000 = 0.0000%
- ✅ **[desktop] 终态截图一致：baseline vs split-fixed** — 像素差异 0/1024000 = 0.0000%
- ✅ **[narrow] 终态截图一致：baseline vs split-bad** — 像素差异 0/329160 = 0.0000%
- ✅ **[narrow] 终态截图一致：baseline vs split-fixed** — 像素差异 0/329160 = 0.0000%
- ✅ **split-fixed 保留拆包的首屏 JS 体积收益** — 首屏入口 JS：baseline 13174B vs fixed 3060B；延后 chunk 11187B（t=1635ms 到达）；减少 10114B
- ✅ **全部组合无页面异常 / 失败请求 / 4xx-5xx** — 6 个场景全部正常

## 关键指标

| 构建 | 视口 | FCP | 挂载t | 入口JS | 延后chunk | 首屏可见CLS | 首屏CLS合计 | 用户CLS | 流程区初始位移 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | desktop | 284ms | 12ms | 13174B | 0B@—ms | 0 | 0 | 0.151 | 0px |
| split-bad | desktop | 48ms | 1632ms | 3060B | 11187B@1631ms | 0.152 | 0.152 | 0.151 | 426px |
| split-fixed | desktop | 56ms | 1636ms | 3060B | 11187B@1635ms | 0 | 0 | 0.151 | 0px |
| baseline | narrow | 48ms | 30ms | 13174B | 0B@—ms | 0 | 0.432 | 0.207 | 0px |
| split-bad | narrow | 40ms | 1628ms | 3060B | 11187B@1626ms | 0.432 | 0.432 | 0.207 | 666px |
| split-fixed | narrow | 56ms | 1636ms | 3060B | 11187B@1634ms | 0 | 0 | 0.207 | 0px |

## 终态像素一致性
- [desktop] baseline vs split-bad：差异率 0.0000%（0 px）
- [desktop] baseline vs split-fixed：差异率 0.0000%（0 px）
- [narrow] baseline vs split-bad：差异率 0.0000%（0 px）
- [narrow] baseline vs split-fixed：差异率 0.0000%（0 px）

报告：`artifacts/report/index.html`（离线打开，图片为相对路径）。
