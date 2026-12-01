// 深拷贝纯数据模型（计划/段/快照都是 JSON 可序列化的普通对象）。
// 不用 structuredClone：它在本应用里会收到 Vue 的 reactive 代理，
// 某些 Chrome 版本下克隆代理会抛 DataCloneError；JSON 往返对我们的数据模型足够且稳定。
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
