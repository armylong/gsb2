import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ledger } from '../lib/ledger';
import { lab } from '../lib/bridge';
import type { MotionProfile, OverrideMode } from '../lib/timing';

const STORAGE_KEY = 'motion-parity.override.v1';
const MQ_QUERY = '(prefers-reduced-motion: reduce)';

interface MotionContextValue {
  /** 操作系统当前是否开启「减少动态效果」（实时跟随变化）。 */
  systemReduced: boolean;
  /** 本页覆盖档位（持久化）。 */
  override: OverrideMode;
  /** 解析后真正生效的剖面。 */
  effective: MotionProfile;
  setOverride: (mode: OverrideMode) => void;
}

const MotionContext = createContext<MotionContextValue | null>(null);

function readStoredOverride(): OverrideMode {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    if (value === 'full' || value === 'reduced' || value === 'system') return value;
  } catch {
    /* localStorage 不可用时退回默认 */
  }
  return 'system';
}

export function MotionProvider({ children }: { children: ReactNode }) {
  const [systemReduced, setSystemReduced] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia(MQ_QUERY).matches
      : false,
  );
  const [override, setOverrideState] = useState<OverrideMode>(readStoredOverride);

  // 实时跟随系统设置变化。
  useEffect(() => {
    const mq = window.matchMedia(MQ_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      setSystemReduced(event.matches);
      ledger.log({
        example: 'global',
        side: 'global',
        kind: 'system',
        text: `系统「减少动态效果」变为${event.matches ? '开启' : '关闭'}；本页覆盖=${
          override === 'system' ? '跟随系统' : override === 'full' ? '完整动效' : '减少动态'
        }，生效剖面随之${
          override === 'system'
            ? event.matches
              ? '切换为减少动态'
              : '切换为普通动效'
            : '保持本页覆盖档位不变'
        }。`,
      });
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
    // override 仅用于日志文案，变化时重新绑定监听器也无妨
  }, [override]);

  const effective: MotionProfile =
    override === 'system' ? (systemReduced ? 'reduced' : 'full') : override;

  // 同步到 <html data-motion>，供页面外壳样式与冒烟脚本读取。
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.motion = effective;
    root.dataset.override = override;
    root.dataset.systemReduced = String(systemReduced);
  }, [effective, override, systemReduced]);

  const setOverride = useCallback((mode: OverrideMode) => {
    setOverrideState(mode);
    try {
      window.localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      /* 忽略持久化失败 */
    }
    ledger.log({
      example: 'global',
      side: 'global',
      kind: 'setting',
      text: `本页动效覆盖切换为「${
        mode === 'system' ? '跟随系统' : mode === 'full' ? '完整动效' : '减少动态'
      }」；生效剖面：${mode === 'system' ? (systemReduced ? '减少动态' : '普通动效') : mode === 'full' ? '普通动效' : '减少动态'}。进行中的操作按新剖面即时结算或继续。`,
    });
  }, [systemReduced]);

  // 把设置入口交给桥接注册表，供脚本驱动。
  useEffect(() => {
    lab.motion = { setOverride };
    return () => {
      lab.motion = null;
    };
  }, [setOverride]);

  // 启动时写一条环境记录。
  useEffect(() => {
    ledger.log({
      example: 'global',
      side: 'global',
      kind: 'system',
      text: `实验室就绪：系统偏好=${systemReduced ? '减少动态' : '无特殊偏好'}，本页覆盖=${
        override === 'system' ? '跟随系统' : override === 'full' ? '完整动效' : '减少动态'
      }，当前生效=${effective === 'reduced' ? '减少动态' : '普通动效'}。`,
      ready: true,
    });
    // 仅在挂载时记录一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo<MotionContextValue>(
    () => ({ systemReduced, override, effective, setOverride }),
    [systemReduced, override, effective, setOverride],
  );

  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>;
}

export function useMotion(): MotionContextValue {
  const ctx = useContext(MotionContext);
  if (!ctx) throw new Error('useMotion 必须在 <MotionProvider> 内使用');
  return ctx;
}
