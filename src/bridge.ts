/**
 * 本地演示的自动化桥：把注册表 / 记录 / 剖面存储 / 脚本定义挂到 window.__motionLab，
 * 供 scripts/smoke.mjs 做端到端冒烟与竞态序列验证。应用本身不依赖它。
 */

import { stageRegistry, rigProfiles } from './state/registry';
import { ledger } from './state/ledger';
import { DEMO_SCRIPTS } from './scripts/definitions';

export interface MotionLabBridge {
  stageRegistry: typeof stageRegistry;
  ledger: typeof ledger;
  rigProfiles: typeof rigProfiles;
  scripts: typeof DEMO_SCRIPTS;
}

declare global {
  interface Window {
    __motionLab?: MotionLabBridge;
  }
}

export function installLabBridge(): void {
  if (typeof window === 'undefined') return;
  window.__motionLab = { stageRegistry, ledger, rigProfiles, scripts: DEMO_SCRIPTS };
}
