import { useEffect, useRef, useState } from 'react';

/**
 * IntersectionObserver 封装：卡片进入 / 离开浏览区域时切换可见状态。
 * rootMargin 提前一屏预热，避免刚好滚到才开始排队。
 */
export function useInView<T extends HTMLElement>(options?: {
  rootMargin?: string;
  threshold?: number;
}): { ref: React.RefObject<T>; inView: boolean } {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setInView(entry.isIntersecting);
        }
      },
      {
        rootMargin: options?.rootMargin ?? '600px 0px',
        threshold: options?.threshold ?? 0.05,
      },
    );
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { ref, inView };
}
