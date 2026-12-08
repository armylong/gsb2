/**
 * Side-by-side preview page for the benchmark.
 *
 * This page only exists to let a human see both render paths at once. The measurements
 * themselves are taken by `bench/run.mjs`, which opens each mode in isolation (two live
 * frames share one renderer thread and would blur the numbers being compared).
 */

const ready = () => {
  const frames = [...document.querySelectorAll<HTMLIFrameElement>('iframe')];
  return frames.every((f) => Boolean(f.contentWindow?.__perf));
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  for (let i = 0; i < 120 && !ready(); i += 1) await sleep(100);
  (window as unknown as { __benchReady?: boolean }).__benchReady = true;
  const note = document.querySelector<HTMLElement>('#log');
  if (note) {
    note.textContent = ready()
      ? '两侧细曲线已就绪。测量请运行 npm run bench（逐侧隔离测量）。'
      : '有入口未就绪。';
  }
}

main();
