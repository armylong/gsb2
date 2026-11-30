let counter = 0

/** 生成带前缀的唯一 id，时间戳 + 自增序列足够本地编辑使用 */
export function uid(prefix = 'id'): string {
  counter += 1
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}${Math.random()
    .toString(36)
    .slice(2, 6)}`
}

/**
 * 深拷贝。先经 JSON 序列化去掉 Vue reactive 代理，
 * 再用 structuredClone 得到普通对象（练习模型只含 JSON 可序列化数据）。
 */
export function clone<T>(value: T): T {
  return structuredClone(JSON.parse(JSON.stringify(value)))
}
