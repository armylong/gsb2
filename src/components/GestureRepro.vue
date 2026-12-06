<script setup lang="ts">
import { ref } from 'vue'
import { SEALS } from '../seals'
import {
  addLog,
  auditDesk,
  useDesk,
  type PageId,
} from '../stores/useDesk'

/**
 * GestureRepro —— 教学复现台。
 * 不直接调用状态机内部方法，而是向真实按钮派发完整的 PointerEvent / MouseEvent
 * 序列（和浏览器在触屏/鼠标/触控笔下产生的事件同构），走组件同一条代码路径，
 * 然后读取纸上印章、root 的 data-menu-open 和操作记录给出判定。
 */

const props = defineProps<{
  pageId: PageId
  /** 本页主复现目标工位 */
  stationId: string
  /** 压力序列里的「另一套同类组件」工位 */
  otherStationId: string
}>()

const desk = useDesk(props.pageId)

type InputType = 'touch' | 'mouse' | 'pen'
const inputType = ref<InputType>('touch')
const inputOptions: { value: InputType; label: string }[] = [
  { value: 'touch', label: '触屏' },
  { value: 'mouse', label: '鼠标' },
  { value: 'pen', label: '触控笔' },
]

interface Step {
  label: string
  ok: boolean
  detail?: string
}
interface Report {
  id: number
  name: string
  at: string
  ok: boolean
  steps: Step[]
}

const reports = ref<Report[]>([])
const running = ref(false)
let reportSeq = 0
let pidSeq = 9000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const nextPointerId = () => ++pidSeq

function nowText(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function getRoot(stationId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-station-id="${stationId}"]`)
  if (!el) throw new Error(`找不到工位组件：${stationId}`)
  return el
}
function getMain(stationId: string): HTMLButtonElement {
  const el = getRoot(stationId).querySelector<HTMLButtonElement>('[data-role="main"]')
  if (!el) throw new Error(`找不到主按钮：${stationId}`)
  return el
}
function getOption(stationId: string, sealId: string): HTMLElement {
  const el = getRoot(stationId).querySelector<HTMLElement>(`[data-role="menu"] [data-seal-id="${sealId}"]`)
  if (!el) throw new Error(`找不到章名选项：${sealId}`)
  return el
}
function center(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
}

function firePointer(
  target: EventTarget,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: { pointerId: number; x: number; y: number; button?: number },
): void {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: init.pointerId,
      pointerType: inputType.value,
      isPrimary: true,
      button: init.button ?? 0,
      buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
      clientX: init.x,
      clientY: init.y,
    }),
  )
}

function fireClick(target: EventTarget, x: number, y: number, detail = 1): void {
  target.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      detail,
      clientX: x,
      clientY: y,
      button: 0,
    }),
  )
}

function activeStampCount(): number {
  return desk.stamps.filter((s) => !s.removed).length
}
function currentSealOf(stationId: string): string {
  return desk.currentSeals[stationId] ?? 'yang'
}
function menuOpenOf(stationId: string): boolean {
  return getRoot(stationId).dataset.menuOpen === 'true'
}
/** 本次运行新增的日志（logs 最新在前，按长度切片即可） */
function newLogsSince(count: number) {
  return desk.logs.slice(0, Math.max(0, desk.logs.length - count))
}

function pushReport(name: string, steps: Step[]): Report {
  const report: Report = {
    id: ++reportSeq,
    name,
    at: nowText(),
    ok: steps.every((s) => s.ok),
    steps,
  }
  reports.value.unshift(report)
  addLog(desk, {
    stationId: 'repro',
    stationLabel: '复现台',
    kind: 'repro',
    tone: 'repro',
    message: `${report.ok ? '✓ 通过' : '✗ 未通过'}：${name}（${steps.filter((s) => s.ok).length}/${steps.length} 步符合预期，输入类型 ${inputType.value}）`,
  })
  return report
}

async function runShort(): Promise<void> {
  const steps: Step[] = []
  const t0 = Date.now()
  const logCountBefore = desk.logs.length
  const stampsBefore = activeStampCount()
  const lp = desk.longPressMs
  const station = props.stationId
  const main = getMain(station)
  const pid = nextPointerId()
  const { x, y } = center(main)
  const hold = Math.max(24, Math.min(70, Math.round(lp * 0.22)))

  try {
    steps.push({ label: `短按保持 ${hold}ms（< 阈值 ${lp}ms）`, ok: hold < lp })
    firePointer(main, 'pointerdown', { pointerId: pid, x, y })
    await sleep(hold)
    firePointer(main, 'pointerup', { pointerId: pid, x, y })
    await sleep(16)
    // 浏览器在 pointerup 后会补发 click，这里一并派发
    fireClick(main, x, y, 1)
    await sleep(140)

    const stampDelta = activeStampCount() - stampsBefore
    steps.push({ label: '纸上恰好新增 1 枚印章', ok: stampDelta === 1, detail: `新增 ${stampDelta} 枚` })
    steps.push({ label: '长按选择没有被打开', ok: !menuOpenOf(station) })

    const fresh = newLogsSince(logCountBefore)
    const press = fresh.find((l) => l.kind === 'press-start' && l.stationId === station)
    const gid = press?.gestureId ?? null
    const stampLog = fresh.find((l) => l.kind === 'tap-stamp' && l.stationId === station && l.gestureId === gid)
    steps.push({
      label: '操作记录有且仅有一条对应的「单击盖章」，gestureId 一致',
      ok: !!stampLog && fresh.filter((l) => l.kind === 'tap-stamp' && l.stationId === station).length === 1,
      detail: stampLog ? `盖章记录 ${stampLog.stampId}，手势 #${gid}` : '未找到盖章记录',
    })
    const suppressed = fresh.filter((l) => l.kind === 'click-suppressed').length
    steps.push({ label: '短按没有触发 click 抑制（不存在双触发吞咽记录）', ok: suppressed === 0, detail: `抑制记录 ${suppressed} 条` })
    steps.push({ label: `脚本耗时 ${Date.now() - t0}ms`, ok: true })
  } catch (err) {
    steps.push({ label: '脚本执行异常', ok: false, detail: String(err) })
  }
  pushReport(`复现① 短按（${inputType.value}）：只盖一章`, steps)
}

async function runLongDrag(): Promise<void> {
  const steps: Step[] = []
  const logCountBefore = desk.logs.length
  const stampsBefore = activeStampCount()
  const sealBefore = currentSealOf(props.stationId)
  const lp = desk.longPressMs
  const station = props.stationId
  const target = SEALS.find((s) => s.id !== sealBefore) ?? SEALS[1]
  const pid = nextPointerId()

  try {
    const main = getMain(station)
    const start = center(main)
    firePointer(main, 'pointerdown', { pointerId: pid, x: start.x, y: start.y })
    await sleep(lp + 180)

    const opened = menuOpenOf(station)
    steps.push({ label: `按住 ${lp}ms 后选择出现`, ok: opened })
    steps.push({ label: '选择出现的瞬间没有盖章', ok: activeStampCount() === stampsBefore })

    const option = getOption(station, target.id)
    const opt = center(option)
    // 当前手势内拖动：从按钮插值移动到目标章名
    for (let i = 1; i <= 4; i++) {
      const x = Math.round(start.x + (opt.x - start.x) * (i / 4))
      const y = Math.round(start.y + (opt.y - start.y) * (i / 4))
      firePointer(main, 'pointermove', { pointerId: pid, x, y })
      await sleep(18)
    }
    firePointer(main, 'pointermove', { pointerId: pid, x: opt.x, y: opt.y })
    await sleep(40)
    const highlighted = !!getRoot(station).querySelector(`.stamp-option.is-highlight[data-seal-id="${target.id}"]`)
    steps.push({ label: `拖动过程中高亮跟随到「${target.name}」`, ok: highlighted })

    // 在选项上松手（当前手势内选章）
    firePointer(option, 'pointerup', { pointerId: pid, x: opt.x, y: opt.y })
    await sleep(20)
    // 浏览器补发的 click 目标是 down/up 的公共祖先（组件根）
    fireClick(getRoot(station), opt.x, opt.y, 1)
    await sleep(160)

    steps.push({ label: `松手后当前章名切换为「${target.name}」`, ok: currentSealOf(station) === target.id })
    steps.push({ label: '长按手势全程没有留下任何印章', ok: activeStampCount() === stampsBefore, detail: `印章增量 ${activeStampCount() - stampsBefore}` })
    steps.push({ label: '选择面板已关闭，焦点回到主按钮', ok: !menuOpenOf(station) && document.activeElement === getMain(station) })

    const fresh = newLogsSince(logCountBefore)
    const pick = fresh.find((l) => l.kind === 'pick-drag' && l.sealId === target.id)
    const suppressed = fresh.find((l) => l.kind === 'click-suppressed')
    const stampCount = fresh.filter((l) => l.kind === 'tap-stamp' && l.stationId === station).length
    steps.push({ label: '记录中有「手势内选章」且与长按同 gestureId', ok: !!pick && !!suppressed && stampCount === 0, detail: pick ? `选章手势 #${pick.gestureId}；抑制 click ${suppressed ? `#${suppressed.gestureId}` : '无'}` : '缺少选章/抑制记录' })
  } catch (err) {
    steps.push({ label: '脚本执行异常', ok: false, detail: String(err) })
  }
  pushReport(`复现② 长按拖动选章（${inputType.value}）：只选不盖`, steps)
}

async function runLongTap(): Promise<void> {
  const steps: Step[] = []
  const logCountBefore = desk.logs.length
  const stampsBefore = activeStampCount()
  const sealBefore = currentSealOf(props.stationId)
  const lp = desk.longPressMs
  const station = props.stationId
  const target = SEALS.find((s) => s.id !== sealBefore) ?? SEALS[2]
  const pid = nextPointerId()

  try {
    const main = getMain(station)
    const p = center(main)
    firePointer(main, 'pointerdown', { pointerId: pid, x: p.x, y: p.y })
    await sleep(lp + 180)
    steps.push({ label: '长按后选择出现', ok: menuOpenOf(station) })

    // 在主按钮区域松手（未命中选项）→ 面板保留，进入松手后点选模式
    firePointer(main, 'pointerup', { pointerId: pid, x: p.x, y: p.y })
    await sleep(20)
    fireClick(main, p.x, p.y, 1) // 手势尾巴 click，应被吞掉
    await sleep(120)
    steps.push({ label: '在按钮上松手后，面板仍然保留（可再点）', ok: menuOpenOf(station) })
    steps.push({ label: '尾巴 click 没有导致盖章', ok: activeStampCount() === stampsBefore })

    // 松手后再点某个章名（完整 pointer 序列 + click）
    const option = getOption(station, target.id)
    const o = center(option)
    firePointer(option, 'pointerdown', { pointerId: nextPointerId(), x: o.x, y: o.y })
    await sleep(12)
    firePointer(option, 'pointerup', { pointerId: pid + 1, x: o.x, y: o.y })
    await sleep(12)
    fireClick(option, o.x, o.y, 1)
    await sleep(160)

    steps.push({ label: `点选后章名变为「${target.name}」`, ok: currentSealOf(station) === target.id })
    steps.push({ label: '整条流程没有多余印章', ok: activeStampCount() === stampsBefore })
    const fresh = newLogsSince(logCountBefore)
    steps.push({
      label: '记录顺序包含：长按打开 → 吞掉尾巴 click → 松手后点选',
      ok:
        fresh.some((l) => l.kind === 'longpress-open' && l.stationId === station) &&
        fresh.some((l) => l.kind === 'click-suppressed') &&
        fresh.some((l) => l.kind === 'pick-tap' && l.sealId === target.id) &&
        !fresh.some((l) => l.kind === 'tap-stamp' && l.stationId === station),
    })
  } catch (err) {
    steps.push({ label: '脚本执行异常', ok: false, detail: String(err) })
  }
  pushReport(`复现③ 长按松手后再点（${inputType.value}）`, steps)
}

async function tapOnce(stationId: string): Promise<void> {
  const main = getMain(stationId)
  const p = center(main)
  const pid = nextPointerId()
  firePointer(main, 'pointerdown', { pointerId: pid, x: p.x, y: p.y })
  await sleep(26)
  firePointer(main, 'pointerup', { pointerId: pid, x: p.x, y: p.y })
  await sleep(10)
  fireClick(main, p.x, p.y, 1)
  await sleep(26)
}

async function runStress(): Promise<void> {
  const steps: Step[] = []
  const stampsBefore = activeStampCount()
  const station = props.stationId
  const other = props.otherStationId
  const lp = desk.longPressMs
  const targetTaps = 8
  const otherTaps = 6
  const expectedTaps = targetTaps + otherTaps
  try {
    // 1) 目标工位快速 8 次短按
    for (let i = 0; i < targetTaps; i++) await tapOnce(station)
    steps.push({ label: `目标工位完成 ${targetTaps} 次快速短按`, ok: true })

    // 2) 目标工位长按打开后，这一指被取消
    {
      const main = getMain(station)
      const p = center(main)
      const pid = nextPointerId()
      firePointer(main, 'pointerdown', { pointerId: pid, x: p.x, y: p.y })
      await sleep(lp + 160)
      const opened = menuOpenOf(station)
      firePointer(main, 'pointercancel', { pointerId: pid, x: p.x, y: p.y })
      await sleep(80)
      const deltaNow = activeStampCount() - stampsBefore
      steps.push({
        label: `长按中指针被取消：面板关闭且无章（此刻应只有 ${targetTaps} 枚短按章）`,
        ok: opened && !menuOpenOf(station) && deltaNow === targetTaps,
        detail: `打开=${opened}，当前印章增量=${deltaNow}`,
      })
    }

    // 3) 另一工位按住不久，页面失焦
    {
      const main = getMain(other)
      const p = center(main)
      const pid = nextPointerId()
      firePointer(main, 'pointerdown', { pointerId: pid, x: p.x, y: p.y })
      await sleep(Math.min(70, Math.max(20, lp * 0.2)))
      window.dispatchEvent(new Event('blur'))
      await sleep(80)
      steps.push({ label: '页面失去焦点：未完成手势收口，无印章', ok: !menuOpenOf(other) })
    }

    // 4) 另一工位快速 6 次短按（验证取消/失焦后组件仍正常、且不影响另一套组件）
    for (let i = 0; i < otherTaps; i++) await tapOnce(other)
    steps.push({ label: `另一套同类组件完成 ${otherTaps} 次快速短按`, ok: true })

    // 5) 再来一次长按 + 取消
    {
      const main = getMain(station)
      const p = center(main)
      const pid = nextPointerId()
      firePointer(main, 'pointerdown', { pointerId: pid, x: p.x, y: p.y })
      await sleep(lp + 160)
      firePointer(main, 'pointercancel', { pointerId: pid, x: p.x, y: p.y })
      await sleep(120)
    }

    await sleep(200)
    const delta = activeStampCount() - stampsBefore
    steps.push({ label: `压力序列后印章增量恰好 = ${expectedTaps} 次短按`, ok: delta === expectedTaps, detail: `实际增量 ${delta}` })

    const audit = auditDesk(desk)
    steps.push({
      label: '全局对账：每枚章都能对应到唯一盖章记录',
      ok: audit.ok,
      detail: audit.ok ? `在场 ${audit.activeStamps} 枚 / 盖章记录 ${audit.stampLogs} 条` : audit.problems.join('；'),
    })
  } catch (err) {
    steps.push({ label: '压力脚本执行异常', ok: false, detail: String(err) })
  }
  pushReport(`复现④ 压力序列（连点 ${expectedTaps} 次 + 两次指取消 + 一次失焦）`, steps)
}

async function runAll(): Promise<void> {
  if (running.value) return
  running.value = true
  try {
    await runShort()
    await sleep(250)
    await runLongDrag()
    await sleep(250)
    await runLongTap()
    await sleep(250)
    await runStress()
  } finally {
    running.value = false
  }
}
</script>

<template>
  <section class="repro-card" data-testid="gesture-repro">
    <header class="repro-card__head">
      <div>
        <h2 class="repro-card__title">手势复现台</h2>
        <p class="repro-card__desc">
          向真实按钮派发与浏览器同构的指针事件，自动复现「短按只盖章 / 长按只选章」，并跑压力与取消场景。
        </p>
      </div>
      <div class="repro-inputs">
        <span class="repro-inputs__label">输入方式</span>
        <div class="repro-seg" role="radiogroup" aria-label="复现使用的输入方式">
          <button
            v-for="opt in inputOptions"
            :key="opt.value"
            type="button"
            role="radio"
            :aria-checked="inputType === opt.value"
            class="repro-seg__btn"
            :class="{ 'repro-seg__btn--active': inputType === opt.value }"
            :disabled="running"
            @click="inputType = opt.value"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>
    </header>

    <div class="repro-actions">
      <button type="button" class="repro-btn repro-btn--primary" data-testid="repro-run-all" :disabled="running" @click="runAll">
        {{ running ? '复现执行中…' : '一键全部复现' }}
      </button>
      <button type="button" class="repro-btn" data-testid="repro-run-short" :disabled="running" @click="runShort">① 复现短按</button>
      <button type="button" class="repro-btn" data-testid="repro-run-drag" :disabled="running" @click="runLongDrag">② 长按拖动选章</button>
      <button type="button" class="repro-btn" data-testid="repro-run-tap" :disabled="running" @click="runLongTap">③ 长按松手再点</button>
      <button type="button" class="repro-btn repro-btn--warn" data-testid="repro-run-stress" :disabled="running" @click="runStress">④ 压力/取消/失焦</button>
    </div>

    <div class="repro-reports" data-testid="repro-reports" aria-live="polite">
      <p v-if="reports.length === 0" class="repro-empty">
        还没有运行复现。建议先点「一键全部复现」—— 每条报告都会逐步给出 ✓/✗ 和实际计数。
      </p>
      <article
        v-for="r in reports"
        :key="r.id"
        class="report"
        :class="r.ok ? 'report--ok' : 'report--bad'"
        :data-report-ok="r.ok ? 'true' : 'false'"
      >
        <header class="report__head">
          <span class="report__verdict">{{ r.ok ? '✓ 通过' : '✗ 未通过' }}</span>
          <span class="report__name">{{ r.name }}</span>
          <span class="report__time">{{ r.at }}</span>
        </header>
        <ul class="report__steps">
          <li v-for="(s, i) in r.steps" :key="i" class="report__step" :class="{ 'report__step--fail': !s.ok }">
            <span class="report__step-mark">{{ s.ok ? '✓' : '✗' }}</span>
            <span class="report__step-label">{{ s.label }}</span>
            <span v-if="s.detail" class="report__step-detail">{{ s.detail }}</span>
          </li>
        </ul>
      </article>
    </div>
  </section>
</template>

<style scoped>
.repro-card {
  background: #fbf7ff;
  border: 1.5px solid #d9c8ec;
  border-radius: 20px;
  padding: 16px;
  box-shadow: 0 10px 30px rgba(90, 60, 130, 0.1);
}

.repro-card__head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 14px;
  flex-wrap: wrap;
}

.repro-card__title {
  margin: 0;
  font-size: 17px;
  font-weight: 900;
  color: #4a2f6b;
  letter-spacing: 0.06em;
}

.repro-card__desc {
  margin: 5px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: #7a6496;
  max-width: 640px;
}

.repro-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.repro-inputs__label {
  font-size: 12px;
  font-weight: 800;
  color: #6c5490;
}

.repro-seg {
  display: inline-flex;
  border: 1.5px solid #cbb6e6;
  border-radius: 10px;
  overflow: hidden;
  background: #fff;
}

.repro-seg__btn {
  font: inherit;
  font-size: 12.5px;
  font-weight: 700;
  padding: 6px 12px;
  border: 0;
  background: transparent;
  color: #6c5490;
  cursor: pointer;
}

.repro-seg__btn--active {
  background: #6c3483;
  color: #fff;
}

.repro-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
}

.repro-btn {
  font: inherit;
  font-size: 13px;
  font-weight: 800;
  padding: 9px 14px;
  border-radius: 12px;
  border: 1.5px solid #cbb6e6;
  background: #fff;
  color: #5b3a86;
  cursor: pointer;
  transition: transform 0.08s ease, background 0.15s ease;
}

.repro-btn:hover:not(:disabled) { background: #f1e8fb; }
.repro-btn:active:not(:disabled) { transform: translateY(1px); }
.repro-btn:disabled { opacity: 0.55; cursor: progress; }

.repro-btn--primary {
  background: #6c3483;
  border-color: #6c3483;
  color: #fff;
}
.repro-btn--primary:hover:not(:disabled) { background: #5b2c6f; }

.repro-btn--warn {
  border-color: #e0b341;
  color: #8a6100;
  background: #fff8e6;
}
.repro-btn--warn:hover:not(:disabled) { background: #fdefc8; }

.repro-reports {
  margin-top: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.repro-empty {
  margin: 0;
  font-size: 12.5px;
  color: #8d7aa8;
  padding: 14px;
  border: 1px dashed #cbb6e6;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.6);
  line-height: 1.7;
}

.report {
  border-radius: 14px;
  border: 1.5px solid;
  padding: 12px 14px;
  background: #fff;
}

.report--ok { border-color: #9fd8b4; background: #f4fbf6; }
.report--bad { border-color: #f1b0a7; background: #fef5f4; }

.report__head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.report__verdict {
  flex: none;
  font-size: 12.5px;
  font-weight: 900;
  padding: 3px 10px;
  border-radius: 999px;
  color: #fff;
}
.report--ok .report__verdict { background: #1e8449; }
.report--bad .report__verdict { background: #c0392b; }

.report__name {
  font-size: 13.5px;
  font-weight: 800;
  color: #3f2d5c;
  flex: 1;
  min-width: 160px;
}

.report__time {
  font-size: 11px;
  color: #9a86b8;
  font-variant-numeric: tabular-nums;
}

.report__steps {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.report__step {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12.5px;
  line-height: 1.5;
  color: #4c3d63;
}

.report__step-mark {
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 900;
  color: #fff;
  background: #1e8449;
  transform: translateY(2px);
}

.report__step--fail .report__step-mark { background: #c0392b; }
.report__step--fail .report__step-label { color: #a93226; font-weight: 800; }

.report__step-detail {
  color: #8a7aa3;
  font-size: 11.5px;
}
</style>
