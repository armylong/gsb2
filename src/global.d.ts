import type { WaxAppState, WaxAutomation, WaxPerfProbe } from './types';

declare global {
  interface Window {
    __WAX_STATE__: WaxAppState;
    __WAX_PERF__: WaxPerfProbe;
    __WAX__: WaxAutomation;
  }
}

export {};
