import { useEffect, useRef } from 'react';
import { lab } from './bridge';
import type { StageAction } from './actions';
import type { MotionProfile } from './timing';

/**
 * 把一个栏位的最新处理函数注册进 LabBridge。
 * 注册一次，内部通过 ref 永远调用最新闭包，避免动作协议拿到过期 state。
 */
export function useStageHandle(
  id: string,
  handlers: {
    dispatch: (action: StageAction) => void;
    reset: () => void;
    setProfile?: (profile: MotionProfile) => void;
  },
): void {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const unregister = lab.register({
      id,
      dispatch: (action) => ref.current.dispatch(action),
      reset: () => ref.current.reset(),
      setProfile: (profile) => ref.current.setProfile?.(profile),
    });
    return unregister;
  }, [id]);
}
