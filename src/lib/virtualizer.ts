/**
 * 变高行虚拟滚动。
 * - 已测量行高存进 heights, 未测量的用 estimatedRowHeight 估算
 * - offsets 为懒构建的前缀和, 任一行高变化后整体失效重建(重建是 O(n), n=几千足够快)
 * - 二分查找把 scrollTop 映射到行索引, 保证跳滚(如直接拖到第 2000 行)也正确
 */
export class Virtualizer {
  private heights: number[] = [];
  private offsets: number[] = [];
  private totalHeight = 0;
  private dirty = true;

  constructor(
    public rowCount: number,
    private estimatedRowHeight: number,
    private overscan: number,
  ) {}

  ensure(count: number) {
    if (count === this.rowCount && this.heights.length === count) return;
    this.rowCount = count;
    this.heights = this.heights.slice(0, count);
    while (this.heights.length < count) this.heights.push(0);
    this.dirty = true;
  }

  private rebuild() {
    this.offsets = new Array(this.rowCount);
    let y = 0;
    for (let i = 0; i < this.rowCount; i++) {
      this.offsets[i] = y;
      y += this.heights[i] || this.estimatedRowHeight;
    }
    this.totalHeight = y;
    this.dirty = false;
  }

  /** 某行高度被真实测量后回写; 高度未变则不触发前缀和重建 */
  setHeight(index: number, height: number) {
    if (index < 0 || index >= this.rowCount) return;
    const h = Math.ceil(height);
    if (this.heights[index] === h) return;
    this.heights[index] = h;
    this.dirty = true;
  }

  getHeight(index: number) {
    return this.heights[index] || this.estimatedRowHeight;
  }

  offsetOf(index: number) {
    if (this.dirty) this.rebuild();
    if (index <= 0) return 0;
    if (index >= this.rowCount) return this.totalHeight;
    return this.offsets[index];
  }

  get total() {
    if (this.dirty) this.rebuild();
    return this.totalHeight;
  }

  /** 二分: 找最后一个 offset <= scrollTop 的行 */
  indexAt(scrollTop: number) {
    if (this.dirty) this.rebuild();
    let lo = 0;
    let hi = this.rowCount - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.offsets[mid] <= scrollTop) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** 当前视口要渲染的行区间(含 overscan) */
  range(scrollTop: number, viewportHeight: number): { start: number; end: number } {
    if (this.rowCount === 0) return { start: 0, end: 0 };
    const start = Math.max(0, this.indexAt(scrollTop) - this.overscan);
    let end = start;
    let y = this.offsetOf(start);
    const bottom = scrollTop + viewportHeight;
    while (end < this.rowCount && y < bottom) {
      y += this.getHeight(end);
      end++;
    }
    end = Math.min(this.rowCount, end + this.overscan);
    return { start, end };
  }
}
