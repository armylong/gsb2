/**
 * 键入帧探针（阅读包加载时立即安装）
 *
 * 在 keydown 时记下绝对时间与当时的访问编号；requestAnimationFrame 回调里
 * 按 keydownAt 归入产生它的访问，再计算“按键到下一帧”的延迟。
 * 探针只挂捕获阶段的 keydown/keyup，不读取输入框内容。
 */
import { noteKeyDown, noteKeyUp, recordTypingProbe } from './visit-store.js';
import { nowAbs } from '../shared/util.js';

const pending = new Map();
const MAX_PENDING = 32;
let frameScheduled = false;

function scheduleFrame() {
  if (frameScheduled) return;
  frameScheduled = true;
  requestAnimationFrame((frameTime) => {
    frameScheduled = false;
    /* 用回调执行时的时间而不是 rAF 的帧时间戳：帧时间戳可能早于
       keydown（上一帧已在途），用它会算出负数。now() 表示“按键后主线程
       第一次重新有帧机会”的时刻，正是被同步负载拖慢的那段时间。 */
    const absFrame = nowAbs();
    void frameTime;
    for (const [key, record] of pending) {
      const frameLatencyMs = Math.max(0, Number(absFrame - record.keydownAt));
      if (!Number.isFinite(frameLatencyMs)) continue;
      if (pending.delete(key)) {
        recordTypingProbe({
          key,
          keydownAt: record.keydownAt,
          keydownPerf: record.keydownPerf,
          frameAt: absFrame,
          frameLatencyMs,
          visitId: record.visitId,
        });
      }
    }
  });
}

function isTypingTarget(event) {
  const target = event.target;
  if (!target || typeof target.tagName !== 'string') return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'textarea') return true;
  if (tag === 'input') {
    const type = String(target.type || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'range', 'color'].includes(type);
  }
  return Boolean(target.isContentEditable);
}

export function installTypingProbe() {
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.isComposing) return;
      const abs = nowAbs();
      const visitId = noteKeyDown(abs);
      if (!visitId) return;
      const key = event.key;
      pending.set(key, {
        key,
        keydownAt: abs,
        keydownPerf: performance.now(),
        visitId,
      });
      if (pending.size > MAX_PENDING) {
        /* 只保留最近按键，避免长时间不产生帧时无限累积 */
        const oldest = pending.keys().next().value;
        pending.delete(oldest);
      }
      scheduleFrame();
    },
    { capture: true, passive: true },
  );

  window.addEventListener(
    'keyup',
    (event) => {
      if (event.isComposing) return;
      noteKeyUp(nowAbs());
    },
    { capture: true, passive: true },
  );

  return () => {
    pending.clear();
  };
}
