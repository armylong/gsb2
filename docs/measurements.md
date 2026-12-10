# 实测记录：两种入口，两条路径，一组固定慢网

生成时间：2026/12/11 07:09:24　·　浏览器：Chrome 159.0.8154.59　·　全部数据由 `harness/run.mjs` 在真实 Chrome 中采集，`harness/analyze.mjs` 整理。

## 实验设置

- 两个入口：`/eager/`（方案 A，把所有图与代码提前）与 `/priority/`（方案 B，关键图优先、高清图按需）。
- 两条路径：只浏览（打开页面并等到 `readyState = complete`）；立即打开高清图（页面加载完成后再点“打开高清细节”）。
- 缓存每次运行都强制关闭；同一组慢网由 Chrome 的网络模拟固定注入。

## 慢网 slow-a　RTT 300 ms · 下行 400 kbps · 上行 200 kbps

### 关键图：何时发现、何时真正开始

| 入口 | 路径 | 发现 | 开始下载 | 发现→开始 | 下载完成 | 同时占用网络 | 高清图开始 | 高清图显示 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A · 全部提前 | 只浏览 | 405 ms | 1308 ms | 903 ms | 2220 ms | 12 个 / 138.9 KB | 377 ms（首屏阶段） | — |
| A · 全部提前 | 立即打开高清图 | 380 ms | 1291 ms | 912 ms | 2196 ms | 12 个 / 138.9 KB | 351 ms（首屏阶段） | ✓ 已显示 |
| B · 关键图优先 | 只浏览 | 362 ms | 363 ms | 1 ms | 1178 ms | 5 个 / 24.8 KB | 未请求 | — |
| B · 关键图优先 | 立即打开高清图 | 359 ms | 359 ms | 1 ms | 1175 ms | 5 个 / 24.8 KB | 3145 ms（点击阶段） | ✓ 已显示 |

### 关键图下载窗口里的竞争者

**A · 全部提前 · 只浏览**（窗口 405–2220 ms，共 12 个请求）

| 请求 | Chrome 优先级 | 字节 | 重叠 |
| --- | --- | --- | --- |
| `/eager/assets/img/hero-hires.webp` | High | 59.8 KB | 1815 ms |
| `/eager/assets/data/constellation-catalog.json` | High | 48.3 KB | 1815 ms |
| `/eager/assets/js/guide-core.js` | Low | 8.2 KB | 1699 ms |
| `/eager/assets/js/entry.js` | Low | 1.8 KB | 1612 ms |
| `/eager/assets/styles.css` | VeryHigh | 11.8 KB | 1203 ms |
| `/eager/assets/js/extra/guide-analytics.js` | High | 0.3 KB | 1136 ms |

**A · 全部提前 · 立即打开高清图**（窗口 380–2196 ms，共 12 个请求）

| 请求 | Chrome 优先级 | 字节 | 重叠 |
| --- | --- | --- | --- |
| `/eager/assets/img/hero-hires.webp` | High | 59.8 KB | 1816 ms |
| `/eager/assets/data/constellation-catalog.json` | High | 48.3 KB | 1816 ms |
| `/eager/assets/js/guide-core.js` | Low | 8.2 KB | 1699 ms |
| `/eager/assets/js/entry.js` | Low | 1.8 KB | 1615 ms |
| `/eager/assets/styles.css` | VeryHigh | 11.8 KB | 1199 ms |
| `/eager/assets/js/extra/guide-analytics.js` | High | 0.3 KB | 1144 ms |

**B · 关键图优先 · 只浏览**（窗口 362–1178 ms，共 5 个请求）

| 请求 | Chrome 优先级 | 字节 | 重叠 |
| --- | --- | --- | --- |
| `/priority/assets/styles.css` | VeryHigh | 11.8 KB | 816 ms |
| `/priority/assets/js/guide-core.js` | Low | 8.2 KB | 669 ms |
| `/priority/assets/img/support-trail.webp` | Low | 2.4 KB | 527 ms |
| `/priority/assets/img/support-dawn.webp` | Low | 1.5 KB | 499 ms |
| `/priority/assets/js/entry.js` | Low | 1.0 KB | 436 ms |

**B · 关键图优先 · 立即打开高清图**（窗口 359–1175 ms，共 5 个请求）

| 请求 | Chrome 优先级 | 字节 | 重叠 |
| --- | --- | --- | --- |
| `/priority/assets/styles.css` | VeryHigh | 11.8 KB | 816 ms |
| `/priority/assets/js/guide-core.js` | Low | 8.2 KB | 670 ms |
| `/priority/assets/img/support-trail.webp` | Low | 2.4 KB | 520 ms |
| `/priority/assets/img/support-dawn.webp` | Low | 1.5 KB | 499 ms |
| `/priority/assets/js/entry.js` | Low | 1.0 KB | 470 ms |

### 首屏与点击阶段的请求字节

| 路径 | A 首屏 | B 首屏 | A 点击阶段 | B 点击阶段 | 首屏像素一致 |
| --- | --- | --- | --- | --- | --- |
| 只浏览 | 14 个 / 149,414 B | 9 个 / 36,714 B | 0 个 / 0 B | 0 个 / 0 B | ✓ |
| 立即打开高清图 | 14 个 / 149,414 B | 9 个 / 36,714 B | 0 个 / 0 B | 1 个 / 61,252 B | ✓ |

### 完整请求清单

**A · 全部提前 · 只浏览**

| 发现 | 开始 | 结束 | 字节 | Chrome 优先级 | 请求 |
| --- | --- | --- | --- | --- | --- |
| 376 ms | 376 ms | 1607 ms | 12,053 B | VeryHigh | `/eager/assets/styles.css` |
| 376 ms | 377 ms | 3828 ms | 61,252 B | High | `/eager/assets/img/hero-hires.webp` |
| 376 ms | 377 ms | 902 ms | 1,570 B | High | `/eager/assets/img/support-dawn.webp` |
| 376 ms | 377 ms | 929 ms | 2,444 B | High | `/eager/assets/img/support-trail.webp` |
| 376 ms | 377 ms | 807 ms | 1,204 B | High | `/eager/assets/img/support-camp.webp` |
| 376 ms | 520 ms | 1136 ms | 2,862 B | High | `/eager/assets/img/support-wind.webp` |
| 377 ms | 807 ms | 3741 ms | 49,417 B | High | `/eager/assets/data/constellation-catalog.json` |
| 377 ms | 903 ms | 1307 ms | 418 B | High | `/eager/assets/js/extra/guide-motion.js` |
| 377 ms | 929 ms | 1369 ms | 462 B | High | `/eager/assets/js/extra/guide-gallery.js` |
| 377 ms | 1136 ms | 1541 ms | 346 B | High | `/eager/assets/js/extra/guide-analytics.js` |
| 405 ms | 1308 ms | 2220 ms | 7,212 B | High | `/eager/assets/img/hero-poster.webp` |
| 521 ms | 1370 ms | 2389 ms | 8,373 B | Low | `/eager/assets/js/guide-core.js` |
| 521 ms | 1541 ms | 2133 ms | 1,801 B | Low | `/eager/assets/js/entry.js` |
| （文档） | — | — | 9,695 B | VeryHigh | `/eager/` |

**A · 全部提前 · 立即打开高清图**

| 发现 | 开始 | 结束 | 字节 | Chrome 优先级 | 请求 |
| --- | --- | --- | --- | --- | --- |
| 351 ms | 351 ms | 1578 ms | 12,053 B | VeryHigh | `/eager/assets/styles.css` |
| 351 ms | 351 ms | 3808 ms | 61,252 B | High | `/eager/assets/img/hero-hires.webp` |
| 351 ms | 351 ms | 878 ms | 1,570 B | High | `/eager/assets/img/support-dawn.webp` |
| 351 ms | 351 ms | 908 ms | 2,444 B | High | `/eager/assets/img/support-trail.webp` |
| 351 ms | 352 ms | 791 ms | 1,204 B | High | `/eager/assets/img/support-camp.webp` |
| 351 ms | 497 ms | 1108 ms | 2,862 B | High | `/eager/assets/img/support-wind.webp` |
| 351 ms | 791 ms | 3724 ms | 49,417 B | High | `/eager/assets/data/constellation-catalog.json` |
| 351 ms | 878 ms | 1291 ms | 418 B | High | `/eager/assets/js/extra/guide-motion.js` |
| 351 ms | 908 ms | 1346 ms | 462 B | High | `/eager/assets/js/extra/guide-gallery.js` |
| 351 ms | 1108 ms | 1524 ms | 346 B | High | `/eager/assets/js/extra/guide-analytics.js` |
| 380 ms | 1291 ms | 2196 ms | 7,212 B | High | `/eager/assets/img/hero-poster.webp` |
| 497 ms | 1346 ms | 2374 ms | 8,373 B | Low | `/eager/assets/js/guide-core.js` |
| 497 ms | 1524 ms | 2113 ms | 1,801 B | Low | `/eager/assets/js/entry.js` |
| （文档） | — | — | 9,695 B | VeryHigh | `/eager/` |

**B · 关键图优先 · 只浏览**

| 发现 | 开始 | 结束 | 字节 | Chrome 优先级 | 请求 |
| --- | --- | --- | --- | --- | --- |
| 362 ms | 363 ms | 1382 ms | 12,053 B | VeryHigh | `/priority/assets/styles.css` |
| 362 ms | 363 ms | 1178 ms | 7,212 B | High | `/priority/assets/img/hero-poster.webp` |
| 362 ms | 363 ms | 861 ms | 1,570 B | Low | `/priority/assets/img/support-dawn.webp` |
| 362 ms | 363 ms | 889 ms | 2,444 B | Low | `/priority/assets/img/support-trail.webp` |
| 509 ms | 510 ms | 1358 ms | 8,373 B | Low | `/priority/assets/js/guide-core.js` |
| 509 ms | 509 ms | 945 ms | 996 B | Low | `/priority/assets/js/entry.js` |
| 1398 ms | 1398 ms | 1701 ms | 1,204 B | Low | `/priority/assets/img/support-camp.webp` |
| 1398 ms | 1398 ms | 1795 ms | 2,862 B | Low | `/priority/assets/img/support-wind.webp` |
| （文档） | — | — | 9,122 B | VeryHigh | `/priority/` |

**B · 关键图优先 · 立即打开高清图**

| 发现 | 开始 | 结束 | 字节 | Chrome 优先级 | 请求 |
| --- | --- | --- | --- | --- | --- |
| 359 ms | 359 ms | 1377 ms | 12,053 B | VeryHigh | `/priority/assets/styles.css` |
| 359 ms | 359 ms | 1175 ms | 7,212 B | High | `/priority/assets/img/hero-poster.webp` |
| 359 ms | 359 ms | 858 ms | 1,570 B | Low | `/priority/assets/img/support-dawn.webp` |
| 359 ms | 359 ms | 878 ms | 2,444 B | Low | `/priority/assets/img/support-trail.webp` |
| 505 ms | 505 ms | 1346 ms | 8,373 B | Low | `/priority/assets/js/guide-core.js` |
| 505 ms | 505 ms | 975 ms | 996 B | Low | `/priority/assets/js/entry.js` |
| 1407 ms | 1407 ms | 1730 ms | 1,204 B | Low | `/priority/assets/img/support-camp.webp` |
| 1407 ms | 1407 ms | 1825 ms | 2,862 B | Low | `/priority/assets/img/support-wind.webp` |
| 3144 ms | 3145 ms | 4628 ms | 61,252 B | Low | `/priority/assets/img/hero-hires.webp` |
| （文档） | — | — | 9,122 B | VeryHigh | `/priority/` |

## 慢网 slow-b　RTT 120 ms · 下行 900 kbps · 上行 400 kbps

### 关键图：何时发现、何时真正开始

| 入口 | 路径 | 发现 | 开始下载 | 发现→开始 | 下载完成 | 同时占用网络 | 高清图开始 | 高清图显示 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A · 全部提前 | 只浏览 | 163 ms | 540 ms | 377 ms | 945 ms | 12 个 / 138.9 KB | 153 ms（首屏阶段） | — |
| A · 全部提前 | 立即打开高清图 | 156 ms | 537 ms | 381 ms | 938 ms | 12 个 / 138.9 KB | 145 ms（首屏阶段） | ✓ 已显示 |
| B · 关键图优先 | 只浏览 | 160 ms | 161 ms | 1 ms | 481 ms | 5 个 / 24.8 KB | 未请求 | — |
| B · 关键图优先 | 立即打开高清图 | 158 ms | 158 ms | 1 ms | 523 ms | 5 个 / 24.8 KB | 2308 ms（点击阶段） | ✓ 已显示 |

### 关键图下载窗口里的竞争者

**A · 全部提前 · 只浏览**（窗口 163–945 ms，共 12 个请求）

| 请求 | Chrome 优先级 | 字节 | 重叠 |
| --- | --- | --- | --- |
| `/eager/assets/img/hero-hires.webp` | High | 59.8 KB | 782 ms |
| `/eager/assets/data/constellation-catalog.json` | High | 48.3 KB | 782 ms |
| `/eager/assets/js/guide-core.js` | Low | 8.2 KB | 728 ms |
| `/eager/assets/js/entry.js` | Low | 1.8 KB | 675 ms |
| `/eager/assets/styles.css` | VeryHigh | 11.8 KB | 523 ms |
| `/eager/assets/js/extra/guide-analytics.js` | High | 0.3 KB | 485 ms |

**A · 全部提前 · 立即打开高清图**（窗口 156–938 ms，共 12 个请求）

| 请求 | Chrome 优先级 | 字节 | 重叠 |
| --- | --- | --- | --- |
| `/eager/assets/img/hero-hires.webp` | High | 59.8 KB | 781 ms |
| `/eager/assets/data/constellation-catalog.json` | High | 48.3 KB | 781 ms |
| `/eager/assets/js/guide-core.js` | Low | 8.2 KB | 727 ms |
| `/eager/assets/js/entry.js` | Low | 1.8 KB | 678 ms |
| `/eager/assets/styles.css` | VeryHigh | 11.8 KB | 520 ms |
| `/eager/assets/js/extra/guide-analytics.js` | High | 0.3 KB | 485 ms |

**B · 关键图优先 · 只浏览**（窗口 160–481 ms，共 5 个请求）

| 请求 | Chrome 优先级 | 字节 | 重叠 |
| --- | --- | --- | --- |
| `/priority/assets/styles.css` | VeryHigh | 11.8 KB | 321 ms |
| `/priority/assets/js/guide-core.js` | Low | 8.2 KB | 257 ms |
| `/priority/assets/img/support-trail.webp` | Low | 2.4 KB | 221 ms |
| `/priority/assets/img/support-dawn.webp` | Low | 1.5 KB | 205 ms |
| `/priority/assets/js/entry.js` | Low | 1.0 KB | 193 ms |

**B · 关键图优先 · 立即打开高清图**（窗口 158–523 ms，共 5 个请求）

| 请求 | Chrome 优先级 | 字节 | 重叠 |
| --- | --- | --- | --- |
| `/priority/assets/styles.css` | VeryHigh | 11.8 KB | 365 ms |
| `/priority/assets/js/guide-core.js` | Low | 8.2 KB | 301 ms |
| `/priority/assets/img/support-trail.webp` | Low | 2.4 KB | 234 ms |
| `/priority/assets/img/support-dawn.webp` | Low | 1.5 KB | 220 ms |
| `/priority/assets/js/entry.js` | Low | 1.0 KB | 184 ms |

### 首屏与点击阶段的请求字节

| 路径 | A 首屏 | B 首屏 | A 点击阶段 | B 点击阶段 | 首屏像素一致 |
| --- | --- | --- | --- | --- | --- |
| 只浏览 | 14 个 / 149,414 B | 9 个 / 36,714 B | 0 个 / 0 B | 0 个 / 0 B | ✓ |
| 立即打开高清图 | 14 个 / 149,414 B | 9 个 / 36,714 B | 0 个 / 0 B | 1 个 / 61,252 B | ✓ |

### 完整请求清单

**A · 全部提前 · 只浏览**

| 发现 | 开始 | 结束 | 字节 | Chrome 优先级 | 请求 |
| --- | --- | --- | --- | --- | --- |
| 152 ms | 152 ms | 686 ms | 12,053 B | VeryHigh | `/eager/assets/styles.css` |
| 152 ms | 153 ms | 1672 ms | 61,252 B | High | `/eager/assets/img/hero-hires.webp` |
| 152 ms | 153 ms | 373 ms | 1,570 B | High | `/eager/assets/img/support-dawn.webp` |
| 152 ms | 153 ms | 384 ms | 2,444 B | High | `/eager/assets/img/support-trail.webp` |
| 152 ms | 153 ms | 335 ms | 1,204 B | High | `/eager/assets/img/support-camp.webp` |
| 152 ms | 216 ms | 477 ms | 2,862 B | High | `/eager/assets/img/support-wind.webp` |
| 152 ms | 335 ms | 1623 ms | 49,417 B | High | `/eager/assets/data/constellation-catalog.json` |
| 152 ms | 373 ms | 540 ms | 418 B | High | `/eager/assets/js/extra/guide-motion.js` |
| 152 ms | 384 ms | 567 ms | 462 B | High | `/eager/assets/js/extra/guide-gallery.js` |
| 152 ms | 477 ms | 648 ms | 346 B | High | `/eager/assets/js/extra/guide-analytics.js` |
| 163 ms | 540 ms | 945 ms | 7,212 B | High | `/eager/assets/img/hero-poster.webp` |
| 216 ms | 568 ms | 1009 ms | 8,373 B | Low | `/eager/assets/js/guide-core.js` |
| 216 ms | 649 ms | 891 ms | 1,801 B | Low | `/eager/assets/js/entry.js` |
| （文档） | — | — | 9,695 B | VeryHigh | `/eager/` |

**A · 全部提前 · 立即打开高清图**

| 发现 | 开始 | 结束 | 字节 | Chrome 优先级 | 请求 |
| --- | --- | --- | --- | --- | --- |
| 144 ms | 145 ms | 677 ms | 12,053 B | VeryHigh | `/eager/assets/styles.css` |
| 144 ms | 145 ms | 1668 ms | 61,252 B | High | `/eager/assets/img/hero-hires.webp` |
| 144 ms | 145 ms | 365 ms | 1,570 B | High | `/eager/assets/img/support-dawn.webp` |
| 144 ms | 145 ms | 377 ms | 2,444 B | High | `/eager/assets/img/support-trail.webp` |
| 144 ms | 145 ms | 327 ms | 1,204 B | High | `/eager/assets/img/support-camp.webp` |
| 144 ms | 211 ms | 471 ms | 2,862 B | High | `/eager/assets/img/support-wind.webp` |
| 144 ms | 327 ms | 1615 ms | 49,417 B | High | `/eager/assets/data/constellation-catalog.json` |
| 144 ms | 365 ms | 537 ms | 418 B | High | `/eager/assets/js/extra/guide-motion.js` |
| 144 ms | 377 ms | 561 ms | 462 B | High | `/eager/assets/js/extra/guide-gallery.js` |
| 144 ms | 471 ms | 641 ms | 346 B | High | `/eager/assets/js/extra/guide-analytics.js` |
| 156 ms | 537 ms | 938 ms | 7,212 B | High | `/eager/assets/img/hero-poster.webp` |
| 211 ms | 561 ms | 1005 ms | 8,373 B | Low | `/eager/assets/js/guide-core.js` |
| 211 ms | 641 ms | 889 ms | 1,801 B | Low | `/eager/assets/js/entry.js` |
| （文档） | — | — | 9,695 B | VeryHigh | `/eager/` |

**B · 关键图优先 · 只浏览**

| 发现 | 开始 | 结束 | 字节 | Chrome 优先级 | 请求 |
| --- | --- | --- | --- | --- | --- |
| 160 ms | 161 ms | 598 ms | 12,053 B | VeryHigh | `/priority/assets/styles.css` |
| 160 ms | 161 ms | 481 ms | 7,212 B | High | `/priority/assets/img/hero-poster.webp` |
| 160 ms | 161 ms | 365 ms | 1,570 B | Low | `/priority/assets/img/support-dawn.webp` |
| 160 ms | 161 ms | 381 ms | 2,444 B | Low | `/priority/assets/img/support-trail.webp` |
| 225 ms | 225 ms | 577 ms | 8,373 B | Low | `/priority/assets/js/guide-core.js` |
| 225 ms | 225 ms | 418 ms | 996 B | Low | `/priority/assets/js/entry.js` |
| 613 ms | 613 ms | 758 ms | 1,204 B | Low | `/priority/assets/img/support-camp.webp` |
| 613 ms | 614 ms | 797 ms | 2,862 B | Low | `/priority/assets/img/support-wind.webp` |
| （文档） | — | — | 9,122 B | VeryHigh | `/priority/` |

**B · 关键图优先 · 立即打开高清图**

| 发现 | 开始 | 结束 | 字节 | Chrome 优先级 | 请求 |
| --- | --- | --- | --- | --- | --- |
| 158 ms | 158 ms | 612 ms | 12,053 B | VeryHigh | `/priority/assets/styles.css` |
| 158 ms | 158 ms | 523 ms | 7,212 B | High | `/priority/assets/img/hero-poster.webp` |
| 158 ms | 159 ms | 378 ms | 1,570 B | Low | `/priority/assets/img/support-dawn.webp` |
| 158 ms | 159 ms | 392 ms | 2,444 B | Low | `/priority/assets/img/support-trail.webp` |
| 222 ms | 222 ms | 588 ms | 8,373 B | Low | `/priority/assets/js/guide-core.js` |
| 222 ms | 222 ms | 406 ms | 996 B | Low | `/priority/assets/js/entry.js` |
| 627 ms | 627 ms | 771 ms | 1,204 B | Low | `/priority/assets/img/support-camp.webp` |
| 627 ms | 627 ms | 810 ms | 2,862 B | Low | `/priority/assets/img/support-wind.webp` |
| 2308 ms | 2308 ms | 2953 ms | 61,252 B | Low | `/priority/assets/img/hero-hires.webp` |
| （文档） | — | — | 9,122 B | VeryHigh | `/priority/` |

## 结论：调整优先级到底改了什么

### 只浏览 · 慢网 slow-a

- 关键图被发现：A 405 ms，B 362 ms。
- 发现到真正开始下载：A 903 ms，B 1 ms。
- 关键图下载窗口里同时占用管道的请求：A 12 个（138.9 KB），B 5 个（24.8 KB）。
- 首屏请求字节：A 149,414 B，B 36,714 B。
- 点击阶段请求字节：A 0 B，B 0 B。
- 首屏完成：A 3956 ms，B 1484 ms。
- 首屏截图逐像素：两边完全一致。

### 立即打开高清图 · 慢网 slow-a

- 关键图被发现：A 380 ms，B 359 ms。
- 发现到真正开始下载：A 912 ms，B 1 ms。
- 关键图下载窗口里同时占用管道的请求：A 12 个（138.9 KB），B 5 个（24.8 KB）。
- 首屏请求字节：A 149,414 B，B 36,714 B。
- 点击阶段请求字节：A 0 B，B 61,252 B。
- 首屏完成：A 3927 ms，B 1482 ms。
- 首屏截图逐像素：两边完全一致。

### 只浏览 · 慢网 slow-b

- 关键图被发现：A 163 ms，B 160 ms。
- 发现到真正开始下载：A 377 ms，B 1 ms。
- 关键图下载窗口里同时占用管道的请求：A 12 个（138.9 KB），B 5 个（24.8 KB）。
- 首屏请求字节：A 149,414 B，B 36,714 B。
- 点击阶段请求字节：A 0 B，B 0 B。
- 首屏完成：A 1805 ms，B 686 ms。
- 首屏截图逐像素：两边完全一致。

### 立即打开高清图 · 慢网 slow-b

- 关键图被发现：A 156 ms，B 158 ms。
- 发现到真正开始下载：A 381 ms，B 1 ms。
- 关键图下载窗口里同时占用管道的请求：A 12 个（138.9 KB），B 5 个（24.8 KB）。
- 首屏请求字节：A 149,414 B，B 36,714 B。
- 点击阶段请求字节：A 0 B，B 61,252 B。
- 首屏完成：A 1789 ms，B 685 ms。
- 首屏截图逐像素：两边完全一致。

## 两条路径都能完成

| 入口 | 路径 | 慢网 | 页面状态 | 高清图 | 截图 |
| --- | --- | --- | --- | --- | --- |
| A · 全部提前 | 只浏览 | slow-a | complete | （不涉及） | 首屏已截图 |
| A · 全部提前 | 只浏览 | slow-b | complete | （不涉及） | 首屏已截图 |
| A · 全部提前 | 立即打开高清图 | slow-a | complete | ✓ 2400 px | 已截图 |
| A · 全部提前 | 立即打开高清图 | slow-b | complete | ✓ 2400 px | 已截图 |
| B · 关键图优先 | 只浏览 | slow-a | complete | （不涉及） | 首屏已截图 |
| B · 关键图优先 | 只浏览 | slow-b | complete | （不涉及） | 首屏已截图 |
| B · 关键图优先 | 立即打开高清图 | slow-a | complete | ✓ 2400 px | 已截图 |
| B · 关键图优先 | 立即打开高清图 | slow-b | complete | ✓ 2400 px | 已截图 |
