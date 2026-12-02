import { useEffect, useRef } from 'react';
import { stageRegistry, type StageHandle, type StageStatus } from './registry';

/**
 * 把一个舞台的最新命令式 API 注册进全局注册表。
 * 注册的是稳定代理，实际 dispatch / getStatus 每渲染从 ref 取最新闭包，
 * 避免定时器回调捕获旧 state。
 */
export function useRegisteredStage(
  id: string,
  api: {
    dispatch: (action: never) => void;
    reset: () => void;
    getStatus: () => StageStatus;
  },
): void {
  const apiRef = useRef(api);
  apiRef.current = api;

  useEffect(() => {
    const handle: StageHandle = {
      id,
      dispatch: (action) => apiRef.current.dispatch(action as never),
      reset: () => apiRef.current.reset(),
      getStatus: () => apiRef.current.getStatus(),
    };
    return stageRegistry.register(handle);
  }, [id]);
}
