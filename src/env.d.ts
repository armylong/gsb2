/// <reference types="vite/client" />

interface Window {
  /** Detail page: measurement hooks used by bench/run.mjs. Absent on the home entry. */
  __perf?: import('./detail/perf').PerfApi;
}
