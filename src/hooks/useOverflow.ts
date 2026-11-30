import { useEffect, useRef, useState } from 'react';
import type { PreviewSize } from '../types';

export interface OverflowResult {
  /** 整个牌面是否超出高度预算 */
  panelOverflowed: boolean;
  /** 溢出高度（px，负数表示还有余量） */
  overflowBy: number;
  /** 逐个段落的溢出情况（段落底边超过面板可视高度即标记） */
  paragraphs: Record<string, boolean>;
}

export interface MeasuredRect {
  bottom: number;
  top: number;
}

/**
 * 纯函数：根据实测几何尺寸判断溢出。
 * 牌面预算 = 面板高度；段落底边超出可视底边即标红。
 */
export function computeOverflow(
  panelHeight: number,
  contentBottom: number,
  paragraphRects: Record<string, MeasuredRect>,
  visibleBottom: number,
): OverflowResult {
  const paragraphs: Record<string, boolean> = {};
  for (const [id, rect] of Object.entries(paragraphRects)) {
    paragraphs[id] = rect.bottom > visibleBottom + 0.5;
  }
  return {
    panelOverflowed: contentBottom > panelHeight + 0.5,
    overflowBy: Math.max(0, contentBottom - panelHeight),
    paragraphs,
  };
}

interface UseOverflowArgs {
  size: PreviewSize;
  paragraphIds: string[];
  /** 内容变化计数（文本、设置变化时 +1），驱动重新测量 */
  revision: number;
}

/**
 * 真实 DOM 测量：监听容器与段落尺寸，字体加载和窗口变化后重测。
 * 测试环境通过 vi.mock 替换本模块，不依赖真实布局。
 */
export function useOverflow({ size, paragraphIds, revision }: UseOverflowArgs) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const paraRefs = useRef<Map<string, HTMLElement>>(new Map());
  const [result, setResult] = useState<OverflowResult>({
    panelOverflowed: false,
    overflowBy: 0,
    paragraphs: {},
  });

  useEffect(() => {
    const measure = () => {
      const scroll = scrollRef.current;
      const inner = innerRef.current;
      if (!scroll || !inner) return;
      const rects: Record<string, MeasuredRect> = {};
      const scrollTop = scroll.getBoundingClientRect().top;
      for (const id of paragraphIds) {
        const el = paraRefs.current.get(id);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        rects[id] = { top: r.top - scrollTop, bottom: r.bottom - scrollTop };
      }
      const visibleBottom = scroll.clientHeight;
      setResult(
        computeOverflow(
          size.height,
          inner.offsetHeight,
          rects,
          visibleBottom,
        ),
      );
    };

    measure();
    const ro = new ResizeObserver(measure);
    if (innerRef.current) ro.observe(innerRef.current);
    paraRefs.current.forEach((el) => ro.observe(el));
    if (document.fonts?.ready) {
      document.fonts.ready.then(measure).catch(() => undefined);
    }
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
    // paragraphIds 用 join 保持引用稳定；revision 负责内容变更触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.width, size.height, paragraphIds.join('|'), revision]);

  const registerPara = (id: string) => (el: HTMLElement | null) => {
    if (el) paraRefs.current.set(id, el);
    else paraRefs.current.delete(id);
  };

  return { result, scrollRef, innerRef, registerPara };
}
