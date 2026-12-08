# 浮标录入样例：生产包代码覆盖率对照报告

- 生成时间：2026-12-08T19:15:50.213Z
- 驱动：真实 Chrome `Chrome/158.0.8127.108`（puppeteer-core + CDP Precise Coverage）
- 对照版本：`ref`（参考版，二级页静态内联） / `split`（拆分版，二级页动态 import）

## 1. 每段加载量与执行覆盖的变化

### 加载量（按段新增的产物文件）

**ref**

| 段 | 新增产物 | 字节 | 对应原始业务行 |
|---|---|---|---|
| cold | `assets/index-DFKUMFSt.js` | 49358 | 562 |

**split**

| 段 | 新增产物 | 字节 | 对应原始业务行 |
|---|---|---|---|
| cold | `assets/index-D_AqITby.js`<br>`assets/entry-cKrAC38I.js`<br>`assets/dom-BoYOk-6S.js` | 18418 | 323 |
| import | `assets/secondary-ITyuNY4W.js` | 34982 | 239 |

### 执行覆盖（功能级，按段累计）

| 版本 | 段 | 已执行原始行 | 功能覆盖 | 已触及功能 |
|---|---|---|---|---|
| ref | cold | 181/575 | 31% | 19/57 |
| ref | record | 266/575 | 46% | 29/57 |
| ref | import | 508/575 | 88% | 53/57 |
| split | cold | 181/575 | 31% | 19/57 |
| split | record | 266/575 | 46% | 29/57 |
| split | import | 508/575 | 88% | 53/57 |

## 2. 普通录入行为一致性

两版「填一条记录」后的表单状态：**一致**（逐字段值、问题码、保存结果、提示文本）。

```json
{
  "ref": {
    "draft": {
      "station": "B-017",
      "observedAt": "2026-12-08T09:00",
      "variable": "气温",
      "value": "6.35"
    },
    "problems": [],
    "saved": [
      {
        "station": "B-017",
        "observedAt": "2026-12-08T09:00",
        "variable": "气温",
        "value": "6.35"
      }
    ],
    "status": "已保存：B-017 2026-12-08T09:00 气温 6.35°C",
    "hint": "校验通过，可以保存。"
  },
  "split": {
    "draft": {
      "station": "B-017",
      "observedAt": "2026-12-08T09:00",
      "variable": "气温",
      "value": "6.35"
    },
    "problems": [],
    "saved": [
      {
        "station": "B-017",
        "observedAt": "2026-12-08T09:00",
        "variable": "气温",
        "value": "6.35"
      }
    ],
    "status": "已保存：B-017 2026-12-08T09:00 气温 6.35°C",
    "hint": "校验通过，可以保存。"
  }
}
```

## 3. 功能分类（主路径 = 冷开 + 填一条）

> - **实现中已没走到**：主路径覆盖率为 0，且直接进入二级页也覆盖不到（含无调用方的死代码）。
> - **应延后到第二入口**：主路径覆盖率为 0，但直接进入二级页能覆盖，说明它属于二级页功能。
> - **分支未覆盖**：功能整体在主路径被执行，但部分分支没有走到。

### ref

| 源码位置（版本无关） | 功能标记 | 主路径覆盖 | 直接进入二级页覆盖 | 分类 | 产物文件 |
|---|---|---|---|---|---|
| `src/app/dom.js:22-34` | `debounce` | 0% | 0% | 实现中已没走到 | assets/index-DFKUMFSt.js |
| `src/app/dom.js:35-41` | `now-stamp` | 0% | 0% | 实现中已没走到 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:225-237` | `entry-dead-undo` | 0% | 0% | 实现中已没走到 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:238-243` | `entry-dead-export` | 0% | 0% | 实现中已没走到 | assets/index-DFKUMFSt.js |
| `src/app/domain.js:98-102` | `is-known-station` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/app/samples.js:12-16` | `samples-import` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/app/samples.js:17-21` | `samples-review` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/main.js:21-35` | `boot-secondary-route` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/import.js:9-15` | `import-mount` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/import.js:16-34` | `import-render` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/import.js:35-41` | `import-parse` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/import.js:42-47` | `import-sample` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/import.js:48-59` | `import-detect` | 0% | 89% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/import.js:60-78` | `import-check-handler` | 0% | 76% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/import.js:79-102` | `import-render-result` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/import.js:103-115` | `import-publish` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/index.js:7-37` | `secondary-mount` | 0% | 90% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/index.js:38-46` | `secondary-pane` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/index.js:47-57` | `secondary-sample` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/review.js:9-15` | `review-mount` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/review.js:16-33` | `review-render` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/review.js:34-38` | `review-sample` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/review.js:39-52` | `review-submit-handler` | 0% | 75% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/review.js:53-64` | `review-load` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/review.js:65-97` | `review-render-table` | 0% | 90% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/review.js:98-110` | `review-decide` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/review.js:111-124` | `review-submit` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/secondary/review.js:125-136` | `review-publish` | 0% | 100% | 应延后到第二入口 | assets/index-DFKUMFSt.js |
| `src/app/dom.js:8-21` | `dom-create` | 83% | 83% | 分支未覆盖 | assets/index-DFKUMFSt.js |
| `src/app/domain.js:30-54` | `validate-record` | 91% | 91% | 分支未覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:20-63` | `entry-render` | 95% | 95% | 分支未覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:152-169` | `entry-submit` | 69% | 0% | 分支未覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:170-181` | `entry-list` | 70% | 0% | 分支未覆盖 | assets/index-DFKUMFSt.js |
| `src/main.js:36-55` | `boot-rules` | 50% | 94% | 分支未覆盖 | assets/index-DFKUMFSt.js |
| `src/app/dom.js:3-7` | `dom-query` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/app/domain.js:4-29` | `domain-constants` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/app/domain.js:55-68` | `coerce-value` | 100% | 0% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/app/domain.js:69-85` | `describe-problems` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/app/domain.js:86-94` | `field-labels` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/app/domain.js:95-97` | `audited-fields` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/app/domain.js:103-107` | `format-record` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/app/samples.js:7-11` | `samples` | 100% | 0% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:11-19` | `entry-mount` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:64-73` | `entry-field-station` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:74-80` | `entry-field-time` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:81-90` | `entry-field-variable` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:91-98` | `entry-field-value` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:99-105` | `entry-input` | 100% | 0% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:106-118` | `entry-coerce` | 100% | 0% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:119-125` | `entry-highlight` | 100% | 0% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:126-142` | `entry-refresh-hint` | 100% | 80% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:143-151` | `entry-mark-fields` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:182-190` | `entry-sample` | 100% | 0% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:191-204` | `entry-fill` | 100% | 0% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/entry/index.js:205-224` | `entry-state` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/main.js:7-14` | `boot` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |
| `src/main.js:15-20` | `boot-entry` | 100% | 100% | 主路径已覆盖 | assets/index-DFKUMFSt.js |

### split

| 源码位置（版本无关） | 功能标记 | 主路径覆盖 | 直接进入二级页覆盖 | 分类 | 产物文件 |
|---|---|---|---|---|---|
| `src/app/dom.js:22-34` | `debounce` | 0% | 0% | 实现中已没走到 | assets/dom-BoYOk-6S.js |
| `src/app/dom.js:35-41` | `now-stamp` | 0% | 0% | 实现中已没走到 | assets/dom-BoYOk-6S.js |
| `src/entry/index.js:225-237` | `entry-dead-undo` | 0% | 0% | 实现中已没走到 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:238-243` | `entry-dead-export` | 0% | 0% | 实现中已没走到 | assets/entry-cKrAC38I.js |
| `src/app/domain.js:98-102` | `is-known-station` | 0% | 100% | 应延后到第二入口 | assets/index-D_AqITby.js |
| `src/app/samples.js:12-16` | `samples-import` | 0% | 100% | 应延后到第二入口 | assets/index-D_AqITby.js |
| `src/app/samples.js:17-21` | `samples-review` | 0% | 100% | 应延后到第二入口 | assets/index-D_AqITby.js |
| `src/main.js:21-35` | `boot-secondary-route` | 0% | 100% | 应延后到第二入口 | assets/index-D_AqITby.js |
| `src/secondary/import.js:9-15` | `import-mount` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/import.js:16-34` | `import-render` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/import.js:35-41` | `import-parse` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/import.js:42-47` | `import-sample` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/import.js:48-59` | `import-detect` | 0% | 89% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/import.js:60-78` | `import-check-handler` | 0% | 76% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/import.js:79-102` | `import-render-result` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/import.js:103-115` | `import-publish` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/index.js:7-37` | `secondary-mount` | 0% | 90% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/index.js:38-46` | `secondary-pane` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/index.js:47-57` | `secondary-sample` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/review.js:9-15` | `review-mount` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/review.js:16-33` | `review-render` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/review.js:34-38` | `review-sample` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/review.js:39-52` | `review-submit-handler` | 0% | 75% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/review.js:53-64` | `review-load` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/review.js:65-97` | `review-render-table` | 0% | 90% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/review.js:98-110` | `review-decide` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/review.js:111-124` | `review-submit` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/secondary/review.js:125-136` | `review-publish` | 0% | 100% | 应延后到第二入口 | assets/secondary-ITyuNY4W.js |
| `src/app/dom.js:8-21` | `dom-create` | 83% | 83% | 分支未覆盖 | assets/dom-BoYOk-6S.js |
| `src/app/domain.js:30-54` | `validate-record` | 91% | 91% | 分支未覆盖 | assets/index-D_AqITby.js |
| `src/entry/index.js:20-63` | `entry-render` | 95% | 95% | 分支未覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:152-169` | `entry-submit` | 69% | 0% | 分支未覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:170-181` | `entry-list` | 70% | 0% | 分支未覆盖 | assets/entry-cKrAC38I.js |
| `src/main.js:36-55` | `boot-rules` | 50% | 94% | 分支未覆盖 | assets/index-D_AqITby.js |
| `src/app/dom.js:3-7` | `dom-query` | 100% | 100% | 主路径已覆盖 | assets/dom-BoYOk-6S.js |
| `src/app/domain.js:4-29` | `domain-constants` | 100% | 100% | 主路径已覆盖 | assets/index-D_AqITby.js |
| `src/app/domain.js:55-68` | `coerce-value` | 100% | 0% | 主路径已覆盖 | assets/index-D_AqITby.js |
| `src/app/domain.js:69-85` | `describe-problems` | 100% | 100% | 主路径已覆盖 | assets/index-D_AqITby.js |
| `src/app/domain.js:86-94` | `field-labels` | 100% | 100% | 主路径已覆盖 | assets/index-D_AqITby.js |
| `src/app/domain.js:95-97` | `audited-fields` | 100% | 100% | 主路径已覆盖 | assets/index-D_AqITby.js |
| `src/app/domain.js:103-107` | `format-record` | 100% | 100% | 主路径已覆盖 | assets/index-D_AqITby.js |
| `src/app/samples.js:7-11` | `samples` | 100% | 0% | 主路径已覆盖 | assets/index-D_AqITby.js |
| `src/entry/index.js:11-19` | `entry-mount` | 100% | 100% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:64-73` | `entry-field-station` | 100% | 100% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:74-80` | `entry-field-time` | 100% | 100% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:81-90` | `entry-field-variable` | 100% | 100% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:91-98` | `entry-field-value` | 100% | 100% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:99-105` | `entry-input` | 100% | 0% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:106-118` | `entry-coerce` | 100% | 0% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:119-125` | `entry-highlight` | 100% | 0% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:126-142` | `entry-refresh-hint` | 100% | 80% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:143-151` | `entry-mark-fields` | 100% | 100% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:182-190` | `entry-sample` | 100% | 0% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:191-204` | `entry-fill` | 100% | 0% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/entry/index.js:205-224` | `entry-state` | 100% | 100% | 主路径已覆盖 | assets/entry-cKrAC38I.js |
| `src/main.js:7-14` | `boot` | 100% | 100% | 主路径已覆盖 | assets/index-D_AqITby.js |
| `src/main.js:15-20` | `boot-entry` | 100% | 100% | 主路径已覆盖 | assets/index-D_AqITby.js |

## 4. 语句级复核：确认两类「未覆盖」的区别

行级覆盖会把打包器合并到同一生成行的多个原始行算作部分覆盖，因此这里再用 CDP 块区间按原始字符位置判定：
**函数体是否执行**、**各语句/分支是否执行**。主路径取 `cold + record` 两段，直接进入二级页取该场景全部段。

### ref

| 功能 | 分类 | 主路径：函数体执行 | 主路径：语句命中 | 直接进入二级页：函数体执行 | 直接进入二级页：语句命中 | 主路径未走到的分支 |
|---|---|---|---|---|---|---|
| `dom-create` | 分支未覆盖 | 是 | 14/17 | 是 | 14/17 | L13 node.addEventListener(key.slice(2), value); |
| `debounce` | 实现中已没走到 | 否 | 0/11 | 否 | 0/11 | L27 clearTimeout(timer); |
| `now-stamp` | 实现中已没走到 | 否 | 0/5 | 否 | 0/5 | — |
| `validate-record` | 分支未覆盖 | 是 | 19/25 | 是 | 21/25 | L39 {<br>L43 {<br>L50 problems.push({ field: 'observedAt', code: 'bad-time' }); |
| `is-known-station` | 应延后到第二入口 | 否 | 0/3 | 是 | 3/3 | — |
| `samples-import` | 应延后到第二入口 | 否 | 0/3 | 是 | 3/3 | — |
| `samples-review` | 应延后到第二入口 | 否 | 0/3 | 是 | 3/3 | — |
| `entry-render` | 分支未覆盖 | 是 | 10/13 | 是 | 10/13 | L53 options.openSecondary(); |
| `entry-submit` | 分支未覆盖 | 是 | 10/16 | 否 | 0/16 | L157 { |
| `entry-list` | 分支未覆盖 | 是 | 8/14 | 否 | 0/14 | L173 return;<br>L174 { |
| `entry-dead-undo` | 实现中已没走到 | 否 | 0/13 | 否 | 0/13 | L228 return false; |
| `entry-dead-export` | 实现中已没走到 | 否 | 0/4 | 否 | 0/4 | — |
| `boot-secondary-route` | 应延后到第二入口 | 否 | 0/6 | 是 | 6/6 | — |
| `boot-rules` | 分支未覆盖 | 是 | 2/2 | 是 | 2/2 | — |
| `import-mount` | 应延后到第二入口 | 否 | 0/4 | 是 | 4/4 | — |
| `import-render` | 应延后到第二入口 | 否 | 0/8 | 是 | 8/8 | — |
| `import-parse` | 应延后到第二入口 | 否 | 0/4 | 是 | 4/4 | — |
| `import-sample` | 应延后到第二入口 | 否 | 0/4 | 是 | 4/4 | L45 box.value = getImportCsv(); |
| `import-detect` | 应延后到第二入口 | 否 | 0/10 | 是 | 9/10 | L53 { |
| `import-check-handler` | 应延后到第二入口 | 否 | 0/17 | 是 | 12/17 | L66 { |
| `import-render-result` | 应延后到第二入口 | 否 | 0/9 | 是 | 7/9 | L82 return; |
| `import-publish` | 应延后到第二入口 | 否 | 0/2 | 是 | 2/2 | — |
| `secondary-mount` | 应延后到第二入口 | 否 | 0/19 | 是 | 15/19 | L29 {<br>L31 options.onBack(); |
| `secondary-pane` | 应延后到第二入口 | 否 | 0/8 | 是 | 6/8 | L42 return; |
| `secondary-sample` | 应延后到第二入口 | 否 | 0/8 | 是 | 7/8 | L50 loadRecords(options.records);<br>L51 {<br>L53 box.value = options.csv; |
| `review-mount` | 应延后到第二入口 | 否 | 0/4 | 是 | 4/4 | — |
| `review-render` | 应延后到第二入口 | 否 | 0/7 | 是 | 7/7 | — |
| `review-sample` | 应延后到第二入口 | 否 | 0/2 | 是 | 2/2 | — |
| `review-submit-handler` | 应延后到第二入口 | 否 | 0/11 | 是 | 8/11 | L43 {<br>L46 { |
| `review-load` | 应延后到第二入口 | 否 | 0/5 | 是 | 5/5 | — |
| `review-render-table` | 应延后到第二入口 | 否 | 0/13 | 是 | 7/13 | L68 return;<br>L69 { |
| `review-decide` | 应延后到第二入口 | 否 | 0/14 | 是 | 12/14 | L103 return;<br>L106 row.classList.toggle('row-good', !!approve);<br>L107 row.classList.toggle('row-bad', !approve); |
| `review-submit` | 应延后到第二入口 | 否 | 0/7 | 是 | 5/7 | L115 return { ok: false, pending: pending.map((r) => r.id) }; |
| `review-publish` | 应延后到第二入口 | 否 | 0/2 | 是 | 2/2 | — |

### split

| 功能 | 分类 | 主路径：函数体执行 | 主路径：语句命中 | 直接进入二级页：函数体执行 | 直接进入二级页：语句命中 | 主路径未走到的分支 |
|---|---|---|---|---|---|---|
| `dom-create` | 分支未覆盖 | 是 | 14/17 | 是 | 14/17 | L13 node.addEventListener(key.slice(2), value); |
| `debounce` | 实现中已没走到 | 否 | 0/11 | 否 | 0/11 | L27 clearTimeout(timer); |
| `now-stamp` | 实现中已没走到 | 否 | 0/5 | 否 | 0/5 | — |
| `validate-record` | 分支未覆盖 | 是 | 19/25 | 是 | 21/25 | L39 {<br>L43 {<br>L50 problems.push({ field: 'observedAt', code: 'bad-time' }); |
| `is-known-station` | 应延后到第二入口 | 否 | 0/3 | 是 | 3/3 | — |
| `samples-import` | 应延后到第二入口 | 否 | 0/3 | 是 | 3/3 | — |
| `samples-review` | 应延后到第二入口 | 否 | 0/3 | 是 | 3/3 | — |
| `entry-render` | 分支未覆盖 | 是 | 10/13 | 是 | 10/13 | L53 options.openSecondary(); |
| `entry-submit` | 分支未覆盖 | 是 | 10/16 | 否 | 0/16 | L157 { |
| `entry-list` | 分支未覆盖 | 是 | 8/14 | 否 | 0/14 | L173 return;<br>L174 { |
| `entry-dead-undo` | 实现中已没走到 | 否 | 0/13 | 否 | 0/13 | L228 return false; |
| `entry-dead-export` | 实现中已没走到 | 否 | 0/4 | 否 | 0/4 | — |
| `boot-secondary-route` | 应延后到第二入口 | 否 | 0/6 | 是 | 6/6 | — |
| `boot-rules` | 分支未覆盖 | 是 | 2/2 | 是 | 2/2 | — |
| `import-mount` | 应延后到第二入口 | 否 | 0/4 | 是 | 4/4 | — |
| `import-render` | 应延后到第二入口 | 否 | 0/8 | 是 | 8/8 | — |
| `import-parse` | 应延后到第二入口 | 否 | 0/4 | 是 | 4/4 | — |
| `import-sample` | 应延后到第二入口 | 否 | 0/4 | 是 | 4/4 | L45 box.value = getImportCsv(); |
| `import-detect` | 应延后到第二入口 | 否 | 0/10 | 是 | 9/10 | L53 { |
| `import-check-handler` | 应延后到第二入口 | 否 | 0/17 | 是 | 12/17 | L66 { |
| `import-render-result` | 应延后到第二入口 | 否 | 0/9 | 是 | 7/9 | L82 return; |
| `import-publish` | 应延后到第二入口 | 否 | 0/2 | 是 | 2/2 | — |
| `secondary-mount` | 应延后到第二入口 | 否 | 0/19 | 是 | 15/19 | L29 {<br>L31 options.onBack(); |
| `secondary-pane` | 应延后到第二入口 | 否 | 0/8 | 是 | 6/8 | L42 return; |
| `secondary-sample` | 应延后到第二入口 | 否 | 0/8 | 是 | 7/8 | L50 loadRecords(options.records);<br>L51 {<br>L53 box.value = options.csv; |
| `review-mount` | 应延后到第二入口 | 否 | 0/4 | 是 | 4/4 | — |
| `review-render` | 应延后到第二入口 | 否 | 0/7 | 是 | 7/7 | — |
| `review-sample` | 应延后到第二入口 | 否 | 0/2 | 是 | 2/2 | — |
| `review-submit-handler` | 应延后到第二入口 | 否 | 0/11 | 是 | 8/11 | L43 {<br>L46 { |
| `review-load` | 应延后到第二入口 | 否 | 0/5 | 是 | 5/5 | — |
| `review-render-table` | 应延后到第二入口 | 否 | 0/13 | 是 | 7/13 | L68 return;<br>L69 { |
| `review-decide` | 应延后到第二入口 | 否 | 0/14 | 是 | 12/14 | L103 return;<br>L106 row.classList.toggle('row-good', !!approve);<br>L107 row.classList.toggle('row-bad', !approve); |
| `review-submit` | 应延后到第二入口 | 否 | 0/7 | 是 | 5/7 | L115 return { ok: false, pending: pending.map((r) => r.id) }; |
| `review-publish` | 应延后到第二入口 | 否 | 0/2 | 是 | 2/2 | — |

## 5. 产物文件回查

按「源文件 + 功能标记」回查，文件名与代码起止位置在两版不同也不影响对照。

### ref 产物

| 产物文件 | 入口/动态 | 字节 | 原始业务行 | 构建注入行 | 含源文件 |
|---|---|---|---|---|---|
| `assets/index-DFKUMFSt.js` | 入口 | 49358 | 562 | 169 | src/app/domain.js<br>src/app/dom.js<br>src/app/samples.js<br>src/entry/index.js<br>node_modules/papaparse/papaparse.min.js<br>src/secondary/import.js<br>src/secondary/review.js<br>src/secondary/index.js<br>src/main.js |

### split 产物

| 产物文件 | 入口/动态 | 字节 | 原始业务行 | 构建注入行 | 含源文件 |
|---|---|---|---|---|---|
| `assets/index-D_AqITby.js` | 入口 | 10781 | 122 | 223 | src/app/domain.js<br>src/app/samples.js<br>src/main.js |
| `assets/dom-BoYOk-6S.js` | 共享 | 647 | 13 | 4 | src/app/dom.js |
| `assets/entry-cKrAC38I.js` | 动态入口 | 6990 | 188 | 6 | src/entry/index.js |
| `assets/secondary-ITyuNY4W.js` | 动态入口 | 34982 | 239 | 41 | node_modules/papaparse/papaparse.min.js<br>src/secondary/import.js<br>src/secondary/review.js<br>src/secondary/index.js |
