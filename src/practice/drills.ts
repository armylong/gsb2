import type { HistoryEntry, BlockedReason, PracticeRuntime, TocNode } from '../types'
import { BUILTIN_MANUALS } from '../data/manuals'
import {
  createInitialDoc,
  findPath,
} from '../engine/tree'
import {
  pushToast,
  practiceHooks,
  replaceDocForPractice,
  store,
} from '../store/doc'

export interface DrillStepDef {
  title: string
  detail: string
}

export interface DrillDef {
  id: PracticeRuntime['drillId']
  title: string
  subtitle: string
  /** 练习卡片上的一句话目标 */
  goal: string
  /** 卡片上展示的关键操作标签 */
  tags: string[]
  steps: DrillStepDef[]
  setup: () => void
}

const M1 = BUILTIN_MANUALS.find((m) => m.id === 'm1-safety')!

function freshPracticeDoc(expanded: string[], selection: string[], activeChapterId: string | null, focusedId: string | null) {
  const doc = createInitialDoc(M1.tree, expanded)
  doc.selection = selection
  doc.activeChapterId = activeChapterId
  doc.focusedId = focusedId
  return doc
}

/** 判断一组页面是否都位于某个章的子树内 */
function allUnderChapter(tree: TocNode[], chapterId: string, ids: string[]): boolean {
  return ids.every((id) => {
    const path = findPath(tree, id)
    return Boolean(path && path.some((n) => n.id === chapterId))
  })
}

const drillMulti: DrillDef = {
  id: 'd1-multi-into-collapsed',
  title: '练习一：把多选相邻页放进折叠章',
  subtitle: '多选 · 相邻组拖动 · 折叠章落点预判',
  goal: '选中的两页被整体拖入折叠的《第二章 实操项目》，并在右侧看到顺序与移动标记。',
  tags: ['多选连选', '拖入折叠章', '落点高亮'],
  steps: [
    {
      title: '确认多选选区',
      detail:
        '场景已替你选中相邻的两页《常见机床一览》《急停按钮位置》（行高亮、复选框勾选）。也可以用 Shift+点击 重新连选。',
    },
    {
      title: '拖到折叠章上',
      detail:
        '按住选中的任一页拖动，把指针移到左侧折叠的《第二章 实操项目》章行中部：章行会变成「放入本章」高亮并标明章首 / 章尾。在章上停留约 0.7 秒会自动展开，可继续对准具体子位置；看到蓝色落点线或绿色放入高亮后松开。',
    },
    {
      title: '核对右侧发布顺序',
      detail:
        '右侧始终显示当前章的发布顺序：《第一章》里两页消失、其余页改号；点选左侧《第二章 实操项目》可看到两页已落入章内并带「移动」标记。',
    },
  ],
  setup() {
    const doc = freshPracticeDoc(
      ['m1-c1', 'm1-c1-1'], // 源页所在链展开；目标章 m1-c2 保持折叠
      ['m1-p4', 'm1-p5'],
      'm1-c1',
      'm1-p4',
    )
    replaceDocForPractice('m1-safety', doc)
    store.practice = {
      drillId: 'd1-multi-into-collapsed',
      phase: 'running',
      stepIndex: 1, // 第 0 步「确认选区」在场景就绪时即完成
      blockedRuleId: null,
      blockedMessage: null,
    }
  },
}

const drillCross: DrillDef = {
  id: 'd2-cross-divider',
  title: '练习二：误越固定分隔页被拦截',
  subtitle: '固定规则 · 跨越屏障 · 选区保留',
  goal: '尝试把固定分隔页一侧的页面拖到另一侧，观察规则拦截与选区保留，再改走合法位置。',
  tags: ['固定分隔页', '规则拦截', '选区保留'],
  steps: [
    {
      title: '试图越过红色分隔页',
      detail:
        '场景已选中《着装与个人防护》。把它向下拖，越过带锁标记的《固定分隔页：安全红线十条》，在分隔页另一侧（例如《入场登记流程》一行的上 / 下半区）松开。',
    },
    {
      title: '阅读挡住移动的规则',
      detail:
        '松手后移动不会生效：选区与勾选保持不变，左下方出现红色拦截条，说明是哪一条规则、哪张固定页挡住了这次跨越；被越过的分隔页会红色闪烁。',
    },
    {
      title: '改放到同侧合法位置',
      detail:
        '不要清空选区。把同一页拖到分隔页的同一侧（例如《工坊开放时间与预约》之前），完成一次合法移动，练习即完成。',
    },
  ],
  setup() {
    const doc = freshPracticeDoc(
      ['m1-c1', 'm1-c1-1'],
      ['m1-p2'],
      'm1-c1',
      'm1-p2',
    )
    replaceDocForPractice('m1-safety', doc)
    store.practice = {
      drillId: 'd2-cross-divider',
      phase: 'running',
      stepIndex: 0,
      blockedRuleId: null,
      blockedMessage: null,
    }
  },
}

export const DRILLS: DrillDef[] = [drillMulti, drillCross]

export function getDrill(id: PracticeRuntime['drillId']): DrillDef {
  return DRILLS.find((d) => d.id === id) ?? drillMulti
}

export function startDrill(id: PracticeRuntime['drillId']): void {
  const def = getDrill(id)
  store.practiceCenterOpen = false
  store.compareOpen = false
  def.setup()
  pushToast({ kind: 'info', title: `练习开始：${def.title.replace(/^练习[一二]：/, '')}`, message: def.subtitle })
}

export function restartDrill(): void {
  if (store.practice) startDrill(store.practice.drillId)
}

export function exitDrill(): void {
  store.practice = null
}

/* ----------------------------- 练习事件判定（注册到 store 钩子） ----------------------------- */

practiceHooks.onBlocked = (reason: BlockedReason) => {
  const p = store.practice
  if (!p || p.phase !== 'running') return
  if (p.drillId === 'd2-cross-divider' && reason.rule?.ruleId === 'rule-divider-m1-fd1') {
    p.blockedRuleId = reason.rule.ruleId
    p.blockedMessage = reason.message
    // 前两步（尝试 + 读懂规则）完成，进入「改走合法位置」
    p.stepIndex = 2
    pushToast({
      kind: 'success',
      title: '拦截成功：这正是本练习要观察的规则',
      message: '选区已保留。接下来把同一页放到分隔页同侧即可完成练习。',
    })
  }
}

practiceHooks.onCommitted = (entry: HistoryEntry) => {
  const p = store.practice
  if (!p || p.phase !== 'running') return

  if (p.drillId === 'd1-multi-into-collapsed') {
    const movedPair = ['m1-p4', 'm1-p5'].every((id) => entry.movedIds.includes(id))
    if (movedPair && allUnderChapter(entry.after.tree, 'm1-c2', ['m1-p4', 'm1-p5'])) {
      p.phase = 'success'
      p.stepIndex = getDrill(p.drillId).steps.length
      pushToast({ kind: 'success', title: '练习一完成', message: '多选相邻页已放入折叠章，右侧顺序与移动标记已更新。' })
    }
    return
  }

  if (p.drillId === 'd2-cross-divider') {
    if (p.blockedRuleId && entry.movedIds.includes('m1-p2')) {
      p.phase = 'success'
      p.stepIndex = getDrill(p.drillId).steps.length
      pushToast({ kind: 'success', title: '练习二完成', message: '你观察了规则拦截，并在分隔页同侧完成了合法移动。' })
    }
  }
}
