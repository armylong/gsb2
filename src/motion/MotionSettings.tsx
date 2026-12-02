/**
 * 动效设置：跟随系统 `prefers-reduced-motion`，并提供本页覆盖开关。
 *
 * - override = 'system' 时，effective 实时跟随媒体查询（用户在系统里切换也能收到）；
 * - override = 'full' | 'reduced' 时强制本页剖面，选择持久化到 localStorage；
 * - 页面根节点写入 data-effective-motion，供外壳级 CSS 使用；
 * - 覆盖切换本身写入状态记录；进行中的补间由各控制器的 applyProfile 负责落点。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { MotionProfile } from '../engine/timing';
import { ledger } from '../state/ledger';

export type OverrideChoice = 'system' | MotionProfile;

interface MotionSettingsValue {
  override: OverrideChoice;
  /** 系统当前是否请求减少动态 */
  systemReduced: boolean;
  /** 最终生效的剖面 */
  effective: MotionProfile;
  setOverride: (choice: OverrideChoice) => void;
}

const STORAGE_KEY = 'motion-parity-lab:override';
const QUERY = '(prefers-reduced-motion: reduce)';

const MotionSettingsContext = createContext<MotionSettingsValue | null>(null);

function readInitialOverride(): OverrideChoice {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'system' || saved === 'full' || saved === 'reduced') return saved;
  } catch {
    /* 隐私模式等场景下 localStorage 不可用，退回默认 */
  }
  return 'system';
}

function readSystemReduced(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(QUERY).matches
    : false;
}

export function MotionSettingsProvider({ children }: { children: ReactNode }) {
  const [override, setOverrideState] = useState<OverrideChoice>(readInitialOverride);
  const [systemReduced, setSystemReduced] = useState<boolean>(readSystemReduced);

  // 实时跟随系统设置
  useEffect(() => {
    const mq = window.matchMedia(QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      setSystemReduced(event.matches);
      ledger.push({
        example: 'system',
        side: 'global',
        kind: 'system',
        text: `系统「减少动态效果」偏好变化：${event.matches ? '开启（reduce）' : '关闭（no-preference）'}`,
      });
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const setOverride = useCallback((choice: OverrideChoice) => {
    setOverrideState((prev) => {
      if (prev === choice) return prev;
      try {
        window.localStorage.setItem(STORAGE_KEY, choice);
      } catch {
        /* 忽略持久化失败 */
      }
      ledger.push({
        example: 'system',
        side: 'global',
        kind: 'mode',
        text:
          choice === 'system'
            ? '本页覆盖开关 → 跟随系统'
            : `本页覆盖开关 → 强制「${choice === 'reduced' ? '减少动态' : '普通动效'}」`,
      });
      return choice;
    });
  }, []);

  const effective: MotionProfile =
    override === 'system' ? (systemReduced ? 'reduced' : 'full') : override;

  useEffect(() => {
    document.documentElement.dataset.effectiveMotion = effective;
  }, [effective]);

  const value = useMemo<MotionSettingsValue>(
    () => ({ override, systemReduced, effective, setOverride }),
    [override, systemReduced, effective, setOverride],
  );

  return (
    <MotionSettingsContext.Provider value={value}>
      {children}
    </MotionSettingsContext.Provider>
  );
}

export function useMotionSettings(): MotionSettingsValue {
  const value = useContext(MotionSettingsContext);
  if (!value) throw new Error('useMotionSettings 必须在 MotionSettingsProvider 内使用');
  return value;
}
