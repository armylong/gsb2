import { useCallback, useRef, useState } from 'react';
import { ledger, type LogEntry, type LogKind } from './ledger';
import { stageRegistry, type StageStatus } from './registry';
import type { ExampleId, LogSide } from '../engine/timing';

/** 本地状态 + 注册表状态同步：组件渲染用 state，脚本/就绪矩阵用 registry */
export function useStageBridge(id: string) {
  const [status, setStatus] = useState<StageStatus>({
    busy: false,
    phase: '就绪',
    landing: '初始状态',
    token: 0,
  });
  const statusRef = useRef(status);
  statusRef.current = status;

  const update = useCallback(
    (next: StageStatus) => {
      statusRef.current = next;
      setStatus(next);
      stageRegistry.setStatus(id, next);
    },
    [id],
  );

  const getStatus = useCallback(() => statusRef.current, []);

  return { status, update, getStatus };
}

/** 生成绑定了例子 / 栏位的日志函数 */
export function useLogger(example: ExampleId | 'system', side: LogSide) {
  return useCallback(
    (kind: LogKind, text: string, extra?: Partial<LogEntry>) => {
      ledger.push({ example, side, kind, text, ...extra });
    },
    [example, side],
  );
}
