import { useLayoutEffect, useRef, useState } from 'react';

/** 观察元素内容盒尺寸(ResizeObserver), 用于视口高宽与冻结列溢出判断 */
export function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      const { width, height } = entry.contentRect;
      setSize((prev) =>
        Math.abs(prev.width - width) > 0.5 || Math.abs(prev.height - height) > 0.5
          ? { width, height }
          : prev,
      );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return { ref, size };
}
