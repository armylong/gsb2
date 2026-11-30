/** JSON 深拷贝：确认组与快照只含普通数据，同时可安全处理 Vue 的响应式代理。 */
export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
