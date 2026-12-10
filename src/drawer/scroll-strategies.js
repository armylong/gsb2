// 抽屉滚动联动的两种实现，操作同一套 DOM（章节进度条 fill、is-visible 类、
// 顶部进度条），终点视觉一致，但触发的布局/绘制范围完全不同。

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// 章节在抽屉视口中的阅读进度：章节刚从下缘进入为 0，
// 章节底边到达上缘为 1。两种策略使用同一公式。
function sectionProgress(secRect, scrollRect) {
  return clamp01(
    (scrollRect.bottom - secRect.top) / (secRect.height + scrollRect.height)
  );
}

function revealVisible(secRect, scrollRect) {
  return (
    secRect.top < scrollRect.bottom - 32 && secRect.bottom > scrollRect.top + 32
  );
}

/**
 * 基线策略（故障复现）：
 * scroll 事件里同步遍历全部章节，每章都
 *   读 getBoundingClientRect -> 写 width（布局属性）-> 读 offsetTop/offsetWidth
 * 形成读写交替的强制同步布局；章节（以及 SVG 图）越多，单次滚动处理越慢，
 * 且所有失效都落在没有 containment 的长文档子树上。
 * 不做 rAF 合并、不做被动?——监听器仍是 passive（无法 preventDefault），
 * 但回调本身的主线程开销与事件次数都如实保留。
 */
export function createBaselineScrollStrategy() {
  const stats = {
    kind: 'baseline-thrash',
    scrollEvents: 0,
    handlerRuns: 0,
    forcedLayoutReads: 0,
    widthWrites: 0,
    ring: [],
  };
  let bound = false;

  return {
    kind: 'baseline-thrash',
    stats,
    bind(scrollEl, getSections, topBar) {
      if (bound) return api;
      bound = true;

      function run() {
        const t0 = performance.now();
        stats.handlerRuns += 1;
        const y = scrollEl.scrollTop;
        const max = scrollEl.scrollHeight - scrollEl.clientHeight;
        // 顶部进度也用 width 驱动（布局属性）
        topBar.style.width = `${(max > 0 ? (y / max) * 100 : 0).toFixed(2)}%`;

        const scrollRect = scrollEl.getBoundingClientRect();
        const sections = getSections();
        for (const sec of sections) {
          const fill = sec.querySelector('.doc-section__progress-fill');
          const rect = sec.getBoundingClientRect();
          stats.forcedLayoutReads += 1;

          const p = sectionProgress(rect, scrollRect);
          if (fill) {
            fill.style.width = `${(p * 100).toFixed(2)}%`; // 写布局属性
            stats.widthWrites += 1;
          }
          sec.classList.toggle('is-visible', revealVisible(rect, scrollRect));

          // 经典布局抖动：写完立即读布局几何，迫使浏览器同步完成布局
          void sec.offsetTop;
          void sec.offsetHeight;
          if (fill) void fill.offsetWidth;
          stats.forcedLayoutReads += 3;
        }
        stats.ring.push({
          t: performance.now(),
          ms: Number((performance.now() - t0).toFixed(3)),
          sections: sections.length,
        });
        if (stats.ring.length > 500) stats.ring.shift();
      }

      const onScroll = () => {
        stats.scrollEvents += 1;
        run();
      };
      scrollEl.addEventListener('scroll', onScroll, { passive: true });

      const api = {
        update: run,
        destroy() {
          scrollEl.removeEventListener('scroll', onScroll);
          bound = false;
        },
      };
      run(); // 首次同步（此时正文可能为空）
      return api;
    },
  };
}

/**
 * 优化策略：
 * - scroll 监听 passive，并用一个 rAF 标志合并同一帧内的多次事件；
 * - 先一次性读完所有章节几何（读阶段），再统一写 transform/类（写阶段），
 *   没有读写交替，不会产生每章一次的强制同步布局；
 * - 进度条用 transform: scaleX，只触发合成/绘制，不触发 layout；
 * - 长章节另有 content-visibility / contain（optimized.css）跳过离屏内容。
 */
export function createOptimizedScrollStrategy() {
  const stats = {
    kind: 'optimized-batched-transform',
    scrollEvents: 0,
    handlerRuns: 0,
    rafSchedules: 0,
    rafRuns: 0,
    geometryReads: 0,
    ring: [],
  };

  return {
    kind: 'optimized-batched-transform',
    stats,
    bind(scrollEl, getSections, topBar) {
      let scheduled = false;

      function run() {
        const t0 = performance.now();
        stats.handlerRuns += 1;
        const y = scrollEl.scrollTop;
        const max = scrollEl.scrollHeight - scrollEl.clientHeight;
        topBar.style.transform = `scaleX(${max > 0 ? y / max : 0})`;

        const scrollRect = scrollEl.getBoundingClientRect();
        const sections = getSections();
        const rects = new Array(sections.length);
        for (let i = 0; i < sections.length; i++) {
          rects[i] = sections[i].getBoundingClientRect();
        }
        stats.geometryReads += sections.length;

        for (let i = 0; i < sections.length; i++) {
          const sec = sections[i];
          const rect = rects[i];
          const fill = sec.querySelector('.doc-section__progress-fill');
          const p = sectionProgress(rect, scrollRect);
          if (fill) fill.style.transform = `scaleX(${p.toFixed(4)})`;
          sec.classList.toggle('is-visible', revealVisible(rect, scrollRect));
        }
        stats.ring.push({
          t: performance.now(),
          ms: Number((performance.now() - t0).toFixed(3)),
          sections: sections.length,
        });
        if (stats.ring.length > 500) stats.ring.shift();
      }

      function flush() {
        scheduled = false;
        stats.rafRuns += 1;
        run();
      }

      const onScroll = () => {
        stats.scrollEvents += 1;
        if (scheduled) return; // 一帧内只调度一次
        scheduled = true;
        stats.rafSchedules += 1;
        requestAnimationFrame(flush);
      };
      scrollEl.addEventListener('scroll', onScroll, { passive: true });

      const api = {
        update: run,
        destroy() {
          scrollEl.removeEventListener('scroll', onScroll);
        },
      };
      run();
      return api;
    },
  };
}
