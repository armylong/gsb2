export {};

declare global {
  interface Window {
    __LAB_READY__?: boolean;
    __LAB_VARIANT__?: 'lazy' | 'bundle-all';
    __LAB_PERF__?: () => import('./perf').LabPerfSnapshot;
    /** 测量脚本用：返回当前主读数区的文本快照，用于打开手册前后一致性核对 */
    __LAB_READINGS_SNAPSHOT__?: () => string;
  }
}
