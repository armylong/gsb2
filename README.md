# gsb2 — 操作提示组件演示

Vue 3 + TypeScript 的可复用右下角操作提示(toast)组件,含两个触发不同提示的演示页面。

## 运行

```bash
npm install
npm run dev      # 开发
npm run build    # 类型检查 + 构建
```

## 结构

- `src/notify/types.ts` — 提示类型:`info` / `success` / `pending` / `error`
- `src/notify/store.ts` — 提示中心:队列、合并、暂停计时、动作防重、读屏播报
- `src/notify/ToastHost.vue` — 容器:渲染可见提示、焦点归还、aria-live 播报区
- `src/notify/ToastItem.vue` — 单条提示:进度条、悬停/聚焦暂停、Esc 关闭
- `src/pages/PageOrders.vue` — 订单页(合并、等待→成功、撤销、失败重试、慢重试晚回)
- `src/pages/PageSettings.vue` — 设置页(含「回放完整演示」)

## 用法

```ts
import { toastStore } from './notify/store'

// 普通提示,dedupeKey 相同的短时间重复提醒会合并并显示 ×N
toastStore.notify({ kind: 'info', title: '草稿已自动保存', dedupeKey: 'draft-save' })

// 等待中的操作,同一操作在原提示上流转状态
const h = toastStore.notify({ kind: 'pending', title: '正在提交订单…' })
await api.submit()
h.update({ kind: 'success', title: '订单提交成功' })
// 或失败:原地变成常驻错误,可带重试
h.update({ kind: 'error', title: '提交失败', actions: [{ label: '重试', role: 'retry', run: ... }] })
```

## 行为约定

- 同时最多可见 3 条,其余排队;错误常驻可见位,不自动关闭
- 悬停或键盘焦点在提示上时暂停倒计时,离开后按剩余时间继续
- 标签页切走全部暂停计时,切回继续;错误不会因切换而消失
- 动作执行期间按钮禁用;凭尝试序号丢弃晚回的旧响应
- 关闭一条提示只取消它自己的请求,不影响同组其他操作
- 提示出现不抢焦点;Esc 关闭后焦点回到进入提示区之前的位置
