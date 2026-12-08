// 懒加载器：只负责“即将进入视口”的卡片取图。
// rootMargin 外扩约 1.5 屏做预取，快速纵向扫过时，仅视口前后这个范围内的卡产生请求与解码。
// 注意不能用大于视口高度的像素值：Chrome 会把超大 rootMargin 钳制到视口尺寸，等于全量预取。
// 百分比相对视口换算，150% 即上下各约 1.5 屏。
const PRELOAD = '150%';

export class LazyLoader {
  constructor(rootMargin = PRELOAD) {
    // rootMargin 是 CSS margin 写法，四个边都要带完整单位；
    // 数字入参按 px，字符串入参（如 '150%'）展开成“上下 150%、左右 0px”。
    const v = typeof rootMargin === 'number' ? `${rootMargin}px` : rootMargin;
    // CSS margin 四值：上 右 下 左；只在纵向外扩，左右为 0
    const margin = `${v} 0px ${v} 0px`;
    if (margin.split(' ').length !== 4) throw new Error(`bad rootMargin: ${margin}`);
    this._cards = new Set();
    this._observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const card = entry.target;
            this._observer.unobserve(card);
            this._cards.delete(card);
            card.startLoad();
          }
        }
      },
      { rootMargin: margin, threshold: 0 },
    );
  }

  watch(cardEl) {
    this._cards.add(cardEl);
    this._observer.observe(cardEl);
  }

  clear() {
    for (const card of this._cards) this._observer.unobserve(card);
    this._cards.clear();
  }
}
