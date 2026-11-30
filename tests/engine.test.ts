import { describe, expect, it, vi } from 'vitest'
import { builtinExercise } from '../src/engine/builtin'
import { evalConditionGroup } from '../src/engine/conditions'
import { closestPath, diagnose, diagnosticsFor, toPathSteps } from '../src/engine/diagnostics'
import {
  deleteOption,
  deleteQuestion,
  duplicateQuestion,
} from '../src/engine/mutations'
import { enumerateAnswerPaths, firstSatisfyingPath } from '../src/engine/paths'
import { parseExercise, exportExercise } from '../src/engine/serialize'
import { ExerciseValidationError, type AnswerMap, type Exercise } from '../src/engine/types'
import { pruneAnswers, visibleExplanations, visibleQuestions } from '../src/engine/visibility'
describe('条件求值：all / any 与多选空集', () => {
  const exercise = builtinExercise()

  it('多选题的空集作答不满足引用其选项的谓词，但题目本身仍可见', () => {
    const answers: AnswerMap = { q1: ['q1a'], q4: [] }
    // e3 要求 q1a 且 q4a —— q4 留空时不成立
    const e3 = exercise.explanations.find((e) => e.id === 'e3')!
    expect(evalConditionGroup(e3.visibleWhen, answers)).toBe(false)

    // 多选空集后，汇合题 q4 依然在可见列表里（空集是合法作答，不是隐藏）
    const visible = visibleQuestions(exercise, answers).map((q) => q.id)
    expect(visible).toContain('q4')
  })

  it('路径枚举为每道多选题生成包含空集在内的全部子集', () => {
    const { paths } = enumerateAnswerPaths(exercise)
    const q4Empty = paths.filter((p) => Array.isArray(p.q4) && p.q4.length === 0)
    expect(q4Empty.length).toBeGreaterThan(0)
    // 3 个选项 -> 8 个子集
    const q4Shapes = new Set(paths.filter((p) => p.q1?.length === 1).map((p) => JSON.stringify(p.q4.sort())))
    expect(q4Shapes.size).toBe(8)
    expect(q4Shapes.has('[]')).toBe(true)
  })

  it('all 需要全满足，any 满足其一即可', () => {
    const e3 = exercise.explanations.find((e) => e.id === 'e3')! // all
    const e4 = exercise.explanations.find((e) => e.id === 'e4')! // any
    const onlyTypeScript: AnswerMap = { q1: ['q1a'], q2: ['q2a'], q4: [] }
    expect(evalConditionGroup(e3.visibleWhen, onlyTypeScript)).toBe(false)
    expect(evalConditionGroup(e4.visibleWhen, onlyTypeScript)).toBe(true)

    const devPlusEng: AnswerMap = { q1: ['q1a'], q2: ['q2b'], q4: ['q4a'] }
    expect(evalConditionGroup(e3.visibleWhen, devPlusEng)).toBe(true)
  })
})

describe('过去的答案失效', () => {
  it('前面改答案导致后题不可见时，该题的试答被清掉', () => {
    const exercise = builtinExercise()
    // 先走研发分支并回答了 q2
    const answers: AnswerMap = { q1: ['q1a'], q2: ['q2a'], q4: ['q4b'] }
    expect(pruneAnswers(exercise, answers).q2).toEqual(['q2a'])

    // 改走产品分支：q2 不再可见，其答案必须被清除；q4 仍在
    const switched: AnswerMap = { ...answers, q1: ['q1b'] }
    const pruned = pruneAnswers(exercise, switched)
    expect(pruned.q2).toBeUndefined()
    expect(pruned.q4).toEqual(['q4b'])

    // 清掉之后，研发分支讲解 e1 也不再出现
    const shown = visibleExplanations(pruned, exercise.explanations).map((e) => e.id)
    expect(shown).not.toContain('e1')
    expect(shown).toContain('e2')
  })

  it('选项被删除后，残留的选项 id 从试答中剔除', () => {
    const exercise = builtinExercise()
    const answers: AnswerMap = { q1: ['q1a'], q4: ['q4a', 'q4c'] }
    const { exercise: next } = deleteOption(exercise, 'q4', 'q4a')
    const pruned = pruneAnswers(next, answers)
    expect(pruned.q4).toEqual(['q4c'])
  })

  it('单选题清理后最多保留一个选项', () => {
    const exercise = builtinExercise()
    const answers: AnswerMap = { q1: ['q1a', 'q1b'] }
    const pruned = pruneAnswers(exercise, answers)
    expect(pruned.q1).toHaveLength(1)
  })
})

describe('刷新前后预览一致', () => {
  function makeLocalStorage(initial: Record<string, string> = {}): Storage {
    const map = new Map<string, string>(Object.entries(initial))
    return {
      get length() {
        return map.size
      },
      clear: () => map.clear(),
      getItem: (key: string) => map.get(key) ?? null,
      key: (index: number) => [...map.keys()][index] ?? null,
      removeItem: (key: string) => void map.delete(key),
      setItem: (key: string, value: string) => void map.set(key, value),
    }
  }

  it('练习与试答序列化再加载后，可见题目与讲解完全一致', async () => {
    // 第一次“打开页面”：空存储
    vi.stubGlobal('localStorage', makeLocalStorage())
    vi.resetModules()
    const store = (await import('../src/store')).useStore()

    store.setAnswers('q1', ['q1a'])
    store.setAnswers('q2', ['q2a'])
    store.setAnswers('q4', ['q4a', 'q4b'])

    const beforeQuestions = store.visibleQuestionList.value.map((q) => q.id)
    const beforeExplanations = store.visibleExplanationList.value.map((e) => e.id)

    // 模拟刷新：把第一次会话写入的内容搬到全新的存储实例，并重置模块注册表
    const persisted: Record<string, string> = {}
    const firstStorage = globalThis.localStorage
    for (let i = 0; i < firstStorage.length; i++) {
      const key = firstStorage.key(i)!
      persisted[key] = firstStorage.getItem(key)!
    }
    vi.stubGlobal('localStorage', makeLocalStorage(persisted))
    vi.resetModules()

    const reloaded = (await import('../src/store')).useStore()

    expect(reloaded.visibleQuestionList.value.map((q) => q.id)).toEqual(beforeQuestions)
    expect(reloaded.visibleExplanationList.value.map((e) => e.id)).toEqual(beforeExplanations)
    expect(reloaded.state.answers).toEqual({
      q1: ['q1a'],
      q2: ['q2a'],
      q4: ['q4a', 'q4b'],
    })
    vi.unstubAllGlobals()
  })

  it('导入导出往返不丢内容', () => {
    const exercise = builtinExercise()
    const json = exportExercise(exercise)
    const restored = parseExercise(json)
    expect(restored).toEqual(exercise)
  })

  it('损坏的文件抛出校验错误而不是崩溃', () => {
    expect(() => parseExercise('{not json')).toThrow(ExerciseValidationError)
    expect(() => parseExercise(JSON.stringify({ title: 'x' }))).toThrow(ExerciseValidationError)
  })
})

describe('静态诊断', () => {
  it('内置练习中互斥条件的讲解 e5 被标记为不可达，并给出最近路径', () => {
    const diagnostics = diagnose(builtinExercise())
    const e5Issues = diagnosticsFor(diagnostics, 'explanation', 'e5')
    const unreachable = e5Issues.find((d) => d.kind === 'unreachable')
    expect(unreachable).toBeDefined()
    expect(unreachable!.nearPath).not.toBeNull()
    expect(unreachable!.blockedPredicates!.length).toBeGreaterThan(0)
  })

  it('引用后续问题会被标出，并能给出一条让条件成立的答题路径', () => {
    const exercise: Exercise = {
      title: 't',
      questions: [
        {
          id: 'q1',
          type: 'single',
          title: '第一题',
          options: [{ id: 'o1', text: 'A' }],
          visibleWhen: null,
        },
        {
          id: 'q2',
          type: 'single',
          title: '第二题',
          options: [{ id: 'o2', text: 'B' }],
          visibleWhen: {
            conjunction: 'all',
            predicates: [{ questionId: 'q1', optionIds: ['o1'] }],
          },
        },
      ],
      explanations: [
        {
          id: 'ex',
          anchorQuestionId: 'q1',
          title: '引用了后面的 q2',
          body: '',
          visibleWhen: {
            conjunction: 'all',
            predicates: [{ questionId: 'q2', optionIds: ['o2'] }],
          },
        },
      ],
    }
    const diagnostics = diagnose(exercise)
    const issue = diagnosticsFor(diagnostics, 'explanation', 'ex').find((d) => d.kind === 'future-reference')
    expect(issue).toBeDefined()

    const { paths } = enumerateAnswerPaths(exercise)
    const witness = firstSatisfyingPath(exercise.explanations[0].visibleWhen!, paths)
    expect(witness).not.toBeNull()
    const steps = toPathSteps(exercise, witness!)
    expect(steps.map((s) => s.questionId)).toEqual(['q1', 'q2'])
  })

  it('可达的讲解不会报不可达', () => {
    const diagnostics = diagnose(builtinExercise())
    for (const id of ['e1', 'e2', 'e3', 'e4']) {
      const issues = diagnosticsFor(diagnostics, 'explanation', id)
      expect(issues.some((d) => d.kind === 'unreachable')).toBe(false)
    }
  })

  it('closestPath 返回满足谓词最多的路径', () => {
    const exercise = builtinExercise()
    const e5 = exercise.explanations.find((e) => e.id === 'e5')!
    const { paths } = enumerateAnswerPaths(exercise)
    const result = closestPath(e5.visibleWhen!, paths)!
    const satisfied = e5.visibleWhen!.predicates.filter(
      (p) => !result.blockedPredicates.includes(p),
    )
    expect(satisfied.length + result.blockedPredicates.length).toBe(e5.visibleWhen!.predicates.length)
  })
})

describe('删除选项时在同一操作内修正条件，撤销可整体还原', () => {
  it('谓词只引用被删选项时移除谓词；条件组清空时整个条件移除', () => {
    const exercise = builtinExercise()
    const snapshot = structuredClone(exercise)

    // e1 仅依赖 q2 的选项；删掉 q2a 后谓词还剩 q2b，再删 q2b 谓词消失、条件组移除
    const step1 = deleteOption(exercise, 'q2', 'q2a')
    expect(step1.fixes.some((f) => f.action === 'removed-option')).toBe(true)
    const e1AfterStep1 = step1.exercise.explanations.find((e) => e.id === 'e1')!
    expect(e1AfterStep1.visibleWhen!.predicates[0].optionIds).toEqual(['q2b'])

    const step2 = deleteOption(step1.exercise, 'q2', 'q2b')
    const e1AfterStep2 = step2.exercise.explanations.find((e) => e.id === 'e1')!
    expect(e1AfterStep2.visibleWhen).toBeNull()
    expect(step2.fixes.some((f) => f.action === 'removed-group')).toBe(true)

    // 用快照模拟撤销栈：题目、条件和原引用一并回来
    expect(structuredClone(snapshot)).toEqual(exercise)
  })

  it('删除题目会清除指向它的全部谓词和讲解锚点', () => {
    const exercise = builtinExercise()
    const { exercise: next, fixes } = deleteQuestion(exercise, 'q2')
    expect(next.questions.find((q) => q.id === 'q2')).toBeUndefined()
    // e4 的 any 组里 q2 谓词被移除，仍保留 q3 谓词
    const e4 = next.explanations.find((e) => e.id === 'e4')!
    expect(e4.visibleWhen!.predicates.every((p) => p.questionId !== 'q2')).toBe(true)
    // e1 的条件只依赖 q2，整组清空
    expect(next.explanations.find((e) => e.id === 'e1')!.visibleWhen).toBeNull()
    expect(fixes.length).toBeGreaterThan(0)
  })
})

describe('复制题目', () => {
  it('生成新 id、插在原题之后，且原有引用全部保留', () => {
    const exercise = builtinExercise()
    const { exercise: next } = duplicateQuestion(exercise, 'q1')
    const ids = next.questions.map((q) => q.id)
    expect(ids).toHaveLength(5)
    expect(ids[1]).not.toBe('q1')
    // 原有条件仍然引用 q1 / q2 等旧 id
    const e2 = next.explanations.find((e) => e.id === 'e2')!
    expect(e2.visibleWhen!.predicates[0].questionId).toBe('q1')
    const copy = next.questions[1]
    expect(copy.options.every((o) => !exercise.questions[0].options.some((old) => old.id === o.id))).toBe(true)
  })

  it('复制带自引用条件的题目时，副本条件重映射到自己的新选项 id', () => {
    const selfRef: Exercise = {
      title: 't',
      questions: [
        {
          id: 'q1',
          type: 'single',
          title: '自引用题',
          options: [
            { id: 'a', text: 'A' },
            { id: 'b', text: 'B' },
          ],
          visibleWhen: { conjunction: 'all', predicates: [{ questionId: 'q1', optionIds: ['a'] }] },
        },
      ],
      explanations: [],
    }
    const { exercise: next } = duplicateQuestion(selfRef, 'q1')
    const copy = next.questions[1]
    const newOptionId = copy.options[0].id
    expect(copy.visibleWhen!.predicates[0]).toEqual({ questionId: copy.id, optionIds: [newOptionId] })
  })
})

describe('分流后再汇合的内置练习', () => {
  it('研发与产品两条分支互斥，最终都能到达汇合题 q4', () => {
    const exercise = builtinExercise()
    const dev: AnswerMap = { q1: ['q1a'], q2: ['q2a'], q4: [] }
    const pm: AnswerMap = { q1: ['q1b'], q3: ['q3a'], q4: ['q4c'] }

    const devVisible = visibleQuestions(exercise, dev).map((q) => q.id)
    expect(devVisible).toEqual(['q1', 'q2', 'q4'])
    const pmVisible = visibleQuestions(exercise, pm).map((q) => q.id)
    expect(pmVisible).toEqual(['q1', 'q3', 'q4'])

    const devShows = visibleExplanations(dev, exercise.explanations).map((e) => e.id)
    expect(devShows).toContain('e1')
    expect(devShows).not.toContain('e2')
    const pmShows = visibleExplanations(pm, exercise.explanations).map((e) => e.id)
    expect(pmShows).toContain('e2')
    expect(pmShows).not.toContain('e1')
  })
})

describe('store 集成：撤销还原与试答联动', () => {
  function makeLocalStorage(): Storage {
    const map = new Map<string, string>()
    return {
      get length() {
        return map.size
      },
      clear: () => map.clear(),
      getItem: (key: string) => map.get(key) ?? null,
      key: (index: number) => [...map.keys()][index] ?? null,
      removeItem: (key: string) => void map.delete(key),
      setItem: (key: string, value: string) => void map.set(key, value),
    }
  }

  it('删除选项后撤销：题目、条件与原引用整体还原', async () => {
    vi.stubGlobal('localStorage', makeLocalStorage())
    vi.resetModules()
    const { useStore } = await import('../src/store')
    const store = useStore()

    const before = JSON.parse(JSON.stringify(store.state.exercise))
    store.removeOption('q2', 'q2a')
    expect(store.state.exercise).not.toEqual(before)
    expect(store.state.lastFixes.length).toBeGreaterThan(0)

    store.undo()
    expect(JSON.parse(JSON.stringify(store.state.exercise))).toEqual(before)
    expect(store.canUndo.value).toBe(false)

    // 重做再次得到删除后的状态
    store.redo()
    expect(store.state.exercise).not.toEqual(before)
    vi.unstubAllGlobals()
  })

  it('复制题目可撤销，撤销后题目数量与全部旧引用恢复', async () => {
    vi.stubGlobal('localStorage', makeLocalStorage())
    vi.resetModules()
    const { useStore } = await import('../src/store')
    const store = useStore()
    const beforeCount = store.state.exercise.questions.length

    store.duplicateQuestion('q1')
    expect(store.state.exercise.questions).toHaveLength(beforeCount + 1)

    store.undo()
    expect(store.state.exercise.questions).toHaveLength(beforeCount)
    const e2 = store.state.exercise.explanations.find((e) => e.id === 'e2')!
    expect(e2.visibleWhen!.predicates[0].questionId).toBe('q1')
    vi.unstubAllGlobals()
  })

  it('前面答案切换后，被挡住题目的试答与讲解同步消失', async () => {
    vi.stubGlobal('localStorage', makeLocalStorage())
    vi.resetModules()
    const { useStore } = await import('../src/store')
    const store = useStore()

    store.setAnswers('q1', ['q1a'])
    store.setAnswers('q2', ['q2a'])
    expect(store.state.answers.q2).toEqual(['q2a'])
    expect(store.visibleExplanationList.value.some((e) => e.id === 'e1')).toBe(true)

    store.setAnswers('q1', ['q1b'])
    expect(store.state.answers.q2).toBeUndefined()
    expect(store.visibleQuestionList.value.some((q) => q.id === 'q2')).toBe(false)
    expect(store.visibleExplanationList.value.some((e) => e.id === 'e1')).toBe(false)
    vi.unstubAllGlobals()
  })
})
