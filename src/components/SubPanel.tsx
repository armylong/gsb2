import { useEffect, useRef } from 'react';
import type { StatusMessage } from '../announcer/types';

interface Props {
  onClose: () => void;
  onIngest: (message: StatusMessage) => void;
}

/**
 * 子面板：用标准 dialog 模式实现。
 * - role="dialog" + aria-modal，打开时焦点移入“关闭”按钮；
 * - Escape 关闭，关闭后焦点回到触发按钮（由父组件管理）；
 * - 面板打开期间只有 panel 作用域的消息会被播报，主页面消息在引擎里暂缓。
 */
export function SubPanel({ onClose, onIngest }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="overlay">
      <div
        ref={panelRef}
        className="panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="panel-title"
      >
        <h2 id="panel-title">子面板（当前唯一可操作界面）</h2>
        <p className="hint">
          面板打开期间，主页面到达的消息只进记录区并标记“暂缓”，不会发声。
        </p>
        <div className="btn-row">
          <button
            type="button"
            className="btn"
            onClick={() =>
              onIngest({
                operationId: 'panel-save',
                operationLabel: '面板保存',
                kind: 'info',
                text: '面板内容已保存',
                scope: 'panel',
                terminal: true,
              })
            }
          >
            面板内保存（普通提示）
          </button>
          <button
            type="button"
            className="btn btn--danger"
            onClick={() =>
              onIngest({
                operationId: 'panel-error',
                operationLabel: '面板校验',
                kind: 'error',
                text: '面板校验失败，请检查必填项',
                scope: 'panel',
                terminal: true,
              })
            }
          >
            面板内触发错误
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              onIngest({
                operationId: 'panel-busy',
                operationLabel: '面板任务',
                kind: 'progress',
                text: '面板任务进行中：50%',
                scope: 'panel',
              })
            }
          >
            面板内进度 50%
          </button>
        </div>
        <button ref={closeRef} type="button" className="btn btn--primary" onClick={onClose}>
          关闭面板并回到主页面
        </button>
      </div>
    </div>
  );
}
