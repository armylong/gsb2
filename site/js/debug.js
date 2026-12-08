// 轻量运行期事件记录：应用内所有关键动作都经 emit() 落一条带时间戳的事件，
// 测量脚本通过 window.__pick.getEvents() 与 Chrome trace / Network 域数据对齐。
const events = [];

export function emit(type, detail = {}) {
  const e = { t: Math.round(performance.now() * 100) / 100, type, ...detail };
  events.push(e);
  try {
    window.dispatchEvent(new CustomEvent('pick:event', { detail: e }));
  } catch {
    /* 测试环境下 window 一定存在，这里仅防御 */
  }
}

export function getEvents() {
  return events.slice();
}

export function mark(name) {
  try {
    performance.mark(name);
  } catch {
    /* ignore */
  }
  emit('mark', { name });
}

export function resetEvents() {
  events.length = 0;
}

window.__pick = {
  getEvents,
  resetEvents,
  emit,
};
