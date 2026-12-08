# 展馆语音导览 · 试听台

一个基于 Vite 的语音试听与波形停顿编辑页，核心目标是回答两个时序问题：

- **什么时间能听到声音？** —— 普通试听的网络/媒体管线耗时
- **什么时间才该去算图？** —— 波形分析的下载、解码与界面挤占成本

## 快速开始

```bash
npm install
npm run generate-audio   # 用 macOS say/afconvert 离线生成 3 段中文语音（已附带产物）
npm run dev              # 开发：http://localhost:5173
npm run build            # 生产构建到 dist/
npm run preview          # 静态预览 dist/（:4173）
npm run test:perf        # 真实浏览器三轮实测，报告输出到 test-results/
```

## 两个功能

1. **普通试听**：点选曲目 → 播放/暂停/拖动跳进度。媒体元素流式播放，浏览器后台线程解码。
2. **波形找停顿**：进入编辑才计算波形，Canvas 画分桶峰值 + 黄色停顿块，点波形或停顿标签可跳转。

## 资源时序（关键设计）

| 时机 | 加载内容 | 不加载 |
|---|---|---|
| 首屏 | HTML / JS / CSS / 摘要 JSON（数 KB） | 任何音频、worker、解码 |
| 点选曲目 | `<audio preload="metadata">` 拉文件头，拿到 duration 即可定位 | 整段音频、Web Audio |
| 点播放 | 媒体管线流式缓冲，后台线程解码出声 | AudioBuffer（JS 堆内无 PCM） |
| 进入编辑 | 懒启动 worker + fetch 音频 + 解码 + 峰值/停顿计算 | — |
| 收起波形区 | `worker.terminate()`，取消在途任务 | 解码缓冲全部随线程释放 |

实测三轮首屏音频请求数均为 **0**，播放前 decode/worker 事件均为 **0**。

## 波形计算的混合架构（重要）

最初设想把 `decodeAudioData` 放进 Web Worker，但在 Chrome / Firefox / WebKit
（含独立 CDP 启动的完整 Chrome）实测确认：**DedicatedWorker 全局没有
`OfflineAudioContext` / `decodeAudioData`** —— Web Audio 里能进 worker 的只有
处理实时流的 `AudioWorklet`，不适合整段离线解码。

因此采用混合方案，各环节都避开 JS 主线程的 CPU 密集工作：

- **fetch + decodeAudioData 在主线程**：解码是浏览器原生实现，跑在浏览器音频线程，
  26 秒样例实测仅 ~10ms，不占 JS 主线程；
- **峰值/停顿计算在 Worker**：真正的 JS 密集循环（1000 桶峰值 + 20ms 窗 RMS 停顿检测）；
- **PCM 零拷贝移交**：`postMessage` 的 transferable 把 `Float32Array` 所有权转给
  worker，算完 worker 不保留任何缓冲，主线程只缓存每段约 4KB 的峰值数组。

## 任务隔离与内存保证

- **jobId 令牌 + AbortController**：重选音频时旧 job 立即作废，主线程 fetch 被真正
  abort，worker 收到 cancel 令牌并在每个阶段边界退出；迟到回传按 jobId 丢弃，
  峰值只可能上屏到自己的音频（测试有「porcelain 峰值从未上屏」断言）。
- **单 worker 实例**：任何时刻只有一个分析任务；收起即 terminate，重开缓存命中时
  不重启 worker，分析未缓存曲目时干净重建，无并行实例。
- **峰值缓存**：同一段重开零下载、零解码；3 段缓存总量 < 12KB。

## 两类延迟如何区分（见 test-results 报告）

- **A 组（首段播得慢）**：`选曲→元数据 / canplay / playing` 与 `play()→可听`，
  反映网络与媒体管线；
- **B 组（算图挤占界面）**：worker 启动、原生线程解码耗时、进编辑→上屏，以及计算窗口内
  主线程 `longtask` 次数/总时长、掉帧数。实测 B 组长任务与掉帧均为 **0**。

若线上 A 组正常而 B 组出现明显长任务，即可判定是波形计算挤占而非首段网络慢。

## 目录结构

```
public/audio/*.m4a        离线生成的三段语音（普通话/台湾国语/粤语，含句间停顿）
scripts/generate-audio.mjs  say + afconvert 生成脚本
src/data/tracks.js        首屏摘要元数据（唯一首屏数据）
src/services/player.js    普通试听（媒体元素，preload=metadata）
src/services/waveform.js  波形服务（fetch/解码/任务令牌/缓存/worker 生命周期）
src/services/waveform.worker.js  峰值与停顿计算（后台线程）
src/services/timeline.js  下载/解码/界面事件时间线
src/ui/waveform-view.js   Canvas 波形视图
tests/perf.mjs            Playwright 三轮实测与断言
```
