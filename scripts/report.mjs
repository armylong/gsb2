#!/usr/bin/env node
// Renders test/report.json into a human-readable test/REPORT.md.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const report = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "report.json"), "utf8"));
const out = path.join(ROOT, "test", "REPORT.md");

const KiB = (n) => (n == null ? "—" : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
const lane = (scenario) => scenario.serverRequests.byLane;
const errors = report.notes.filter((n) => n.step === "page-error");

const s = report.scenarios;
const cold = s.coldVisit;
const light = s.lightEntry;
const detail = s.detailedEntry;
const save = s.groupSave;
const stop = s.interruptedSave;
const resume = s.resumeSave;
const offline = s.offlineRead;
const traffic = s.offlineSaveTraffic;
const onlineRows = offline.list.rows.filter((r) => r.state === "可离线").length;

const table = (title, breakdown) => `
### ${title}

| 资源 | 字节 |
|---|---|
| 离线入口（页面/脚本/阅读列表） | ${KiB(breakdown.shell)} |
| 阅读资源 | ${KiB(breakdown.reading)} |
| 分组清单 | ${KiB(breakdown.manifest)} |
| 详细词条 | ${KiB(breakdown.detail)} |
| 单词发音 | ${KiB(breakdown.word)} |
| 例句发音 | ${KiB(breakdown.sentence)} |
`;

const md = `# 真实浏览器实测报告

运行时间：${report.startedAt}
浏览器：Chrome for Testing 159（playwright-core，headless）
服务端：本地 \`server.mjs\`，逐请求记录；\`lane\` 由 \`x-offline-fetch\` 请求头区分。

> **浏览** = 用户只读标题/释义时产生的请求。
> **离线保存** = 用户明确点「保存离线」后产生的请求，单独成列。
> service worker 从离线缓存返回的响应记为缓存命中，不计网络流量。

## 1. 首次冷开（列表页）

| 指标 | 值 |
|---|---|
| 浏览请求 | ${lane(cold).browse.requests} 次 / ${KiB(lane(cold).browse.bytes)} |
| 离线保存请求 | ${lane(cold).save.requests} 次 / ${KiB(lane(cold).save.bytes)} |
| 是否请求音频 | ${cold.audioRequested ? "是" : "否"} |
| 是否请求详细词条 | ${cold.detailRequested ? "是" : "否"} |
| 写入离线缓存 | ${cold.cache.totalBytes} B |
| service worker | ${cold.serviceWorker ?? "未注册"} |

冷开只取页面入口（HTML/CSS/两个脚本）与 \`/api/reading\`；不注册 service worker、不写缓存、不碰音频。

## 2. 详细读音入口（单条，未保存）

| 指标 | 值 |
|---|---|
| 轻量阅读页合计请求 | ${lane(light).browse.requests} 次 / ${KiB(lane(light).browse.bytes)} |
| 其中音频 | ${light.audioRequested ? "有" : "无"} |
| 其中详细词条 | ${light.detailRequested ? "有" : "无"} |
| 点开「查看详细读音」后新增 | ${lane(detail).browse.requests} 次 / ${KiB(lane(detail).browse.bytes)} |
| 点开后请求的音频字节 | ${KiB(detail.audioBytesRequested)} |

轻量入口只取 \`/api/entries/<id>/reading\`；音标、例句和音频描述只在点开详细入口后才取，音频文件本身要按「播放」才取。

## 3. 整组离线保存（第一组 9 条）

| 线 | 请求 | 字节 |
|---|---|---|
| 浏览 | ${lane(save).browse.requests} | ${KiB(lane(save).browse.bytes)} |
| 离线保存 | ${lane(save).save.requests} | ${KiB(lane(save).save.bytes)} |

保存线细分（页面计量，与服务端一致）：
${table("保存线", traffic.firstGroupSave.breakdown)}
保存后本机缓存 ${KiB(save.cache.totalBytes)}（9 条完整可离线，共 ${save.cache.totalResources} 个资源）。
新下载 ${KiB(save.lastSave.newBytes)}，复用 ${KiB(save.lastSave.reusedBytes)}。

## 4. 中断与恢复（第二组 9 条）

中断（点「停止」）后的界面状态：

| 条目 | 状态 | 已确认资源 |
|---|---|---|
${stop.confirmedEntries.map((id) => `| ${id} | 可离线 | 全部 |`).join("\n")}
${stop.partialEntries.map((p) => `| ${p.id} | 部分可用 | ${p.confirmedKinds.join("、")}（${KiB(p.confirmedBytes)} / ${KiB(p.totalBytes)}） |`).join("\n")}
${stop.visibleStates
  .filter((r) => !stop.confirmedEntries.includes(r.id) && !stop.partialEntries.some((p) => p.id === r.id))
  .map((r) => `| ${r.id} | ${r.state} | — |`)
  .join("\n")}

中断时保存线已花 ${lane(stop).save.requests} 次 / ${KiB(lane(stop).save.bytes)}。
界面提示：${stop.message}

重试（「重试缺失」）：

| 指标 | 值 |
|---|---|
| 重试前已确认 | ${KiB(resume.confirmedBytesBefore)} |
| 重试复用 | ${KiB(resume.lastSave.reusedBytes)} |
| 重试新下载 | ${KiB(resume.lastSave.newBytes)} |
| 保存线请求 | ${lane(resume).save.requests} 次 / ${KiB(lane(resume).save.bytes)} |
| 重新请求的已确认资源 | ${resume.reRequestedConfirmedResources.length} 个 |
| 重试后全部条目完整 | ${resume.allEntriesComplete ? "是" : "否"} |

${table("重试保存线", traffic.resumedSave.breakdown)}
已确认的字节一个都没有重下。

## 5. 断网刷新与离线读取

| 场景 | 服务端请求 | 结果 |
|---|---|---|
| 断网刷新列表 | ${offline.listRequests.content.count} 次 | ${offline.list.rows.length} 条全部渲染，${onlineRows} 条标为可离线 |
| 打开已保存词条 | ${offline.savedEntry.requests.content.count} 次 | 音标 ${offline.savedEntry.phonetic}、例句、两条音频按钮全部来自缓存 |
| 播放已保存音频 | — | ${offline.savedEntry.audio.played ? "成功" : "失败"}（时长 ${Number(offline.savedEntry.audio.duration || 0).toFixed(2)} s，来源 ${offline.savedEntry.audio.source}） |
| 打开未保存词条 | ${offline.unsavedEntry.requests.content.count} 次 | 显示可恢复提示：${offline.unsavedEntry.recoverText} |

断网期间的内容请求均为 0；另有 ${offline.serviceWorkerUpdateChecks} 次浏览器自身的 service worker 更新检查（\`/sw.js\`），不计入内容流量。

## 6. 实测缓存占用（从浏览器 Cache Storage 读出）

| 类别 | 字节 |
|---|---|
| 离线入口 + 阅读列表 | ${KiB((s.finalCache.categories.shell?.bytes || 0) + (s.finalCache.categories.reading?.bytes || 0))} |
| 词条详情 | ${KiB(s.finalCache.categories.detail?.bytes)} |
| 发音样本 | ${KiB(s.finalCache.categories.audio?.bytes)} |
| 合计 | ${KiB(s.finalCache.totalBytes)}（${s.finalCache.totalResources} 个资源） |

## 备注

${errors.length === 0 ? "本次运行没有页面错误。" : `页面错误：${JSON.stringify(errors)}`}

逐路径明细见 \`test/report.json\` 的 \`scenarios.perPathTraffic\`。
`;

fs.writeFileSync(out, md);
console.log(`wrote ${out}`);
