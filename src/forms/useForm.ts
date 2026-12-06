import { computed, reactive, ref } from 'vue'
import type { Validator } from './validators'

/**
 * 一个轻量表单模型：
 *  - form 是响应式数据，组件卸载/弹层开关都不会清空它（草稿由示例页持有）
 *  - errors 只保存当前未通过的字段；输入时即时重校该字段
 *  - revision 每次输入自增，用于判断“迟到回执对应的快照是否已过期”
 *  - order 决定错误摘要里的字段顺序与“第一处错误”
 */
export function useForm<T extends Record<string, any>>(
  initial: T,
  rules: Partial<Record<keyof T, Array<Validator<T>>>>,
  order: Array<keyof T>,
) {
  const form = reactive({ ...initial }) as T
  const errors = reactive<Record<string, string>>({})
  const touched = reactive<Record<string, boolean>>({})
  const revision = ref(0)

  function validateKey(key: keyof T): string | null {
    const list = rules[key] ?? []
    for (const rule of list) {
      const message = rule(form[key], form)
      if (message) {
        errors[String(key)] = message
        return message
      }
    }
    delete errors[String(key)]
    return null
  }

  /** 全量校验，返回第一处错误的 key（按 order）。 */
  function validateAll(): { ok: boolean; firstKey: keyof T | null } {
    let firstKey: keyof T | null = null
    for (const key of order) {
      touched[String(key)] = true
      const message = validateKey(key)
      if (message && firstKey === null) firstKey = key
    }
    return { ok: firstKey === null, firstKey }
  }

  function handleInput(key: keyof T): void {
    revision.value += 1
    if (errors[String(key)]) validateKey(key)
  }

  function handleBlur(key: keyof T): void {
    touched[String(key)] = true
    validateKey(key)
  }

  function reset(): void {
    Object.assign(form, initial)
    for (const key of Object.keys(errors)) delete errors[key]
    for (const key of Object.keys(touched)) delete touched[key]
    revision.value += 1
  }

  const errorKeys = computed<Array<keyof T>>(() =>
    order.filter((key) => errors[String(key)]),
  )
  const firstErrorKey = computed<keyof T | null>(() => errorKeys.value[0] ?? null)
  const hasErrors = computed(() => errorKeys.value.length > 0)
  const isDirty = computed(() => JSON.stringify(form) !== JSON.stringify(initial))

  return {
    form,
    errors,
    touched,
    revision,
    errorKeys,
    firstErrorKey,
    hasErrors,
    isDirty,
    validateKey,
    validateAll,
    handleInput,
    handleBlur,
    reset,
  }
}

export type FormApi<T extends Record<string, any>> = ReturnType<typeof useForm<T>>
