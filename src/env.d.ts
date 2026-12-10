/// <reference types="vite/client" />

import type { MedCapturedError } from './types';

/**
 * 全局构建期注入的场景标识。
 * 由各 scenarios/<id>/vite.config.ts 通过 define 注入，
 * 使同一份业务源码在六个对照版本中都能显示当前构建场景徽章。
 */
declare global {
  const __SCENARIO_ID__: string;
  const __SCENARIO_TITLE__: string;

  interface ImportMetaEnv {
    /** 后端 API 基址（非敏感，所有场景一致） */
    readonly VITE_MED_API_BASE?: string;
    /** 场景 05 中被误加 VITE_ 前缀、错误打入客户端包的伪造密钥（仅事故场景存在） */
    readonly VITE_MED_API_KEY?: string;
    readonly VITE_MED_SIGNING_SECRET?: string;
    readonly VITE_LEGACY_INTERNAL_TOKEN?: string;
    readonly VITE_CLOUD_ACCESS_KEY_ID?: string;
    readonly VITE_SCENARIO_NOTE?: string;
  }

  interface MedAftersalesApi {
    /** 当前构建场景 id */
    getScenarioId(): string;
    /** 可控触发指定故障：diagnose | render | async */
    trigger(kind: 'diagnose' | 'render' | 'async'): MedCapturedError | Promise<MedCapturedError>;
    /** 读取浏览器实际捕获到的全部压缩报错 */
    getCaptured(): MedCapturedError[];
    /** 清空已捕获报错 */
    clearCaptured(): void;
  }

  interface Window {
    __medAftersales?: MedAftersalesApi;
  }
}

export {};
