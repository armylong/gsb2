# 听音复核台（乐器维修组 · 本地复核页）

同一工单**校准前 / 校准后**两版录音沿同一条「工单时间轴」试听的纯本地页面。TypeScript + Vite，
零运行时框架依赖，构建产物是纯静态文件。所有录音与工单均为**确定性合成的虚构数据**，不含真实音频。

## 解决的核心问题

- 两版录音起点不同（开头多录的 pre-roll）、其中一版中段有缺录：按各自播放进度对照会错位。
  本页面以**工单时刻**为唯一时间真相，文件位移只在抓取/切样本时经分段映射得到，
  **缺录区不写入文件、不占位移，缺录之后的敲键不会前移**。
- 听到杂音要就地换版本：切换版本保留当前工单时刻，两版听到的是同一次敲键。
- 慢网连点 / 断线：会话代号 + AbortController 保证只有最后一次确认的位置与版本发声；
  缺录（gap）与暂时取不到（blocked）是两个明确区分的状态；已缓存分片断线后仍可听。
- 窄屏与重开工单：时刻、版本、所选敲键、复核标记按工单持久化，常用操作有键盘快捷键。

## 快速开始

```bash
npm install
npm run gen        # 生成合成工单与 WAV（已随仓库附带，可重复生成复现）
npm run build      # 类型检查 + 产出 dist/
npm run preview    # 起静态服务（默认 2Mbps / 120ms RTT 限速）→ http://127.0.0.1:5173
```

开发模式：`npm run dev`。
发布：把 `dist/` 整个目录交给任意静态服务器 / 对象存储即可，无需后端。

## 复算验收（两份结果，互为印证）

```bash
npm run verify:calc   # 纯 Node 复算，不依赖浏览器：流量、80ms 时序、语料体量
npm run verify        # Playwright 真机：在 2Mbps/120ms 服务下端到端跑 12 项检查
```

结果写入 `verify-results/recompute.json` 与 `verify-results/browser.json`，口径见
[docs/VERIFY.md](docs/VERIFY.md)。当前结果：

| 指标 | 要求 | 实测 | 结论 |
| --- | --- | --- | --- |
| 冷开 + 10 位置×两版各 2s 传输 | ≤ 6 MiB | 约 1.25 MiB（20 次 Range，重复下载计入） | PASS |
| 两版同敲键发声时刻 vs 标注 | ≤ 80 ms | PCM 起振检测最大偏差 ≈ 18 ms；离线调度切片偏移 0 ms | PASS |
| 主工单两版原音合计 | ≥ 64 MiB，各 ≥ 20 min | 72.49 MiB，各 1200 s | PASS |

## 键盘操作

`Space` 播放/暂停 · `←/→` 退/进 2s（`Shift` 组合 10s）· `↑/↓` 上/下一敲键 ·
`1/2` 切校准前/后（保留时刻）· `M` 标记当前敲键 · `R` 断线恢复后续播。

## 目录结构

```
public/data/            合成产物（manifest.json + audio/*.wav），不下载就不会被请求
scripts/
  generate-data.mjs     确定性合成：工单、敲键、pre-roll、缺录、可识别敲键音
  server.mjs            静态服务：Range 分片 + 带宽/RTT 限速 + 断线模拟 + 流量统计
  verify-calc.mjs       纯 Node 复算
  verify.mjs            Playwright 真机复核
src/lib/
  timeline.ts           工单时刻 ↔ 文件时刻分段映射（缺录不前移的数学核心）
  chunk-store.ts        Range 分片抓取 / 缓存 / 会话竞态隔离
  engine.ts             WebAudio 采样级调度、缺录跳过、断线 blocked/续播
  wav.ts                最小 PCM WAV 解码
  persistence.ts        按工单的 localStorage 持久化
  types.ts              领域类型
```

## 数据与隐私

全部工单（`WO-2026-*`）、技师、乐器与录音均为虚构。生成器用固定随机种子，
`npm run gen` 可逐字节复现；`manifest.json` 内带每个 WAV 的 sha256 与字节大小，生成时自检。
