import { useEffect, useRef, useState } from 'react';

export interface FocusAnchorInfo {
  key: string;
  label: string;
}

export interface ReflowEvent {
  count: number;
  at: number;
  width: number;
}

/**
 * 焦点锚定守护(需求 4):
 * 所有可聚焦元素都带稳定的 data-focus-key(基于 profileId+groupId+控件名,
 * 而不是「第几行第几列」)。窗口缩放导致预览换行时, React 复用同一 key 的
 * DOM 节点, 焦点本来就不会跳到旧坐标; 这里再做一层兜底:
 * 重排结束后若焦点已丢失到 body, 把焦点还给锚定元素, 并记录重排事件供状态栏展示。
 */
export function useFocusAnchor(stageRef: React.RefObject<HTMLElement | null>) {
  const [anchor, setAnchor] = useState<FocusAnchorInfo | null>(null);
  const [reflow, setReflow] = useState<ReflowEvent>({ count: 0, at: 0, width: 0 });
  const anchorRef = useRef<FocusAnchorInfo | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    anchorRef.current = anchor;
  }, [anchor]);

  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      const el = target?.closest?.<HTMLElement>('[data-focus-key]') ?? null;
      if (el?.dataset.focusKey) {
        const info = { key: el.dataset.focusKey, label: el.dataset.focusLabel ?? el.dataset.focusKey };
        setAnchor(info);
      }
    };
    document.addEventListener('focusin', onFocusIn);

    const scheduleCheck = () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        const width = stageRef.current?.clientWidth ?? window.innerWidth;
        setReflow((r) => ({ count: r.count + 1, at: Date.now(), width }));
        const a = anchorRef.current;
        if (!a) return;
        const escaped =
          typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(a.key) : a.key.replace(/"/g, '\\"');
        const el = document.querySelector<HTMLElement>(`[data-focus-key="${escaped}"]`);
        const active = document.activeElement;
        const focusLost =
          !active || active === document.body || !document.contains(active as Node | null);
        // 只有当锚点元素仍在、且焦点确实丢失时才夺回; 用户主动点了别的控件时不抢。
        if (el && focusLost) {
          el.focus({ preventScroll: true });
        }
      }, 220);
    };

    window.addEventListener('resize', scheduleCheck);
    let ro: ResizeObserver | null = null;
    let firstRoCallback = true;
    if (typeof ResizeObserver !== 'undefined' && stageRef.current) {
      ro = new ResizeObserver(() => {
        // 观察启动时会立即回调一次初始尺寸, 不计入「缩放导致的重排」
        if (firstRoCallback) {
          firstRoCallback = false;
          return;
        }
        scheduleCheck();
      });
      ro.observe(stageRef.current);
    }

    return () => {
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('resize', scheduleCheck);
      ro?.disconnect();
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [stageRef]);

  return { anchor, reflow };
}
