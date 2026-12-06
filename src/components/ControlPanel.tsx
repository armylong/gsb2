import { useRef, useState } from 'react';
import type { Scope, StatusMessage } from '../announcer/types';

interface Props {
  scope: Scope;
  onIngest: (message: StatusMessage) => void;
  onOpenPanel: () => void;
}

/**
 * 主页面手动控件：每一个按钮都模拟一类后台到达。
 * 点击后焦点不离开按钮——所有反馈只走 live region 与画面镜像。
 */
export function ControlPanel({ scope, onIngest, onOpenPanel }: Props) {
  const saveSeq = useRef(0);
  const readSeq = useRef(0);
  const timers = useRef<number[]>([]);
  const [readRunning, setReadRunning] = useState<string | null>(null);

  const clearTimers = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
    setReadRunning(null);
  };

  const fireSaved = () => {
    saveSeq.current += 1;
    const id = `manual-save-${saveSeq.current}`;
    onIngest({
      operationId: id,
      operationLabel: `手动保存 ${saveSeq.current}`,
      kind: 'info',
      text: `第 ${saveSeq.current} 次保存已完成`,
      scope: 'main',
      terminal: true,
    });
  };

  const fireBurst = () => {
    // 同一同步任务内三条入站 → 引擎同批合并
    const id = 'manual-burst';
    const mk = (text: string, terminal = false): StatusMessage => ({
      operationId: id,
      operationLabel: '批量保存',
      kind: 'info',
      text,
      scope: 'main',
      terminal,
    });
    onIngest(mk('批量任务：开始提交'));
    onIngest(mk('批量任务：写入中'));
    onIngest(mk('批量任务：三项都已保存', true));
  };

  const fireUrgentError = () => {
    onIngest({
      operationId: `manual-err-${Date.now()}`,
      operationLabel: '紧急校验',
      kind: 'error',
      text: '保存失败：服务器拒绝了这次写入，请立即检查',
      scope: 'main',
      terminal: true,
    });
  };

  const fireErrorDuringPolite = () => {
    // 普通提示与错误同一批：错误进 alert 立即播，普通提示照常进 polite
    const id = `manual-mix-${Date.now()}`;
    onIngest({
      operationId: id,
      operationLabel: '混合到达',
      kind: 'info',
      text: '后台同步正在进行',
      scope: 'main',
    });
    onIngest({
      operationId: id,
      operationLabel: '混合到达',
      kind: 'error',
      text: '同步中断：网络不可用',
      scope: 'main',
      terminal: true,
    });
  };

  const startRead = (fail: boolean) => {
    readSeq.current += 1;
    const n = readSeq.current;
    const id = `manual-read-${n}`;
    setReadRunning(id);
    const label = `手动读取 ${n}`;
    const steps: Array<[number, StatusMessage]> = [
      [400, { operationId: id, operationLabel: label, kind: 'progress', text: `读取 ${n}：20%`, scope: 'main' }],
      [900, { operationId: id, operationLabel: label, kind: 'progress', text: `读取 ${n}：60%`, scope: 'main' }],
      [
        1400,
        fail
          ? { operationId: id, operationLabel: label, kind: 'error', text: `读取 ${n} 失败：文件损坏`, scope: 'main', terminal: true }
          : { operationId: id, operationLabel: label, kind: 'progress', text: `读取 ${n}：100%，读取完成`, scope: 'main', terminal: true },
      ],
      // 故意迟到的旧进度：终态之后到达，应被丢弃
      [1900, { operationId: id, operationLabel: label, kind: 'progress', text: `读取 ${n}：60%`, scope: 'main' }],
    ];
    steps.forEach(([delay, msg]) => {
      timers.current.push(window.setTimeout(() => onIngest(msg), delay));
    });
    timers.current.push(window.setTimeout(() => setReadRunning(null), 2100));
  };

  return (
    <section className="card" aria-label="手动触发区">
      <h2>主页面控件</h2>
      <p className="hint">
        当前可操作界面：<strong>{scope === 'main' ? '主页面' : '子面板'}</strong>
        。点击任意按钮后请不要移动焦点，听读屏如何播报。
      </p>
      <div className="btn-row">
        <button type="button" className="btn" onClick={fireSaved}>
          触发“已保存”提示
        </button>
        <button type="button" className="btn" onClick={fireBurst}>
          一口气来三条普通提示（验证合并）
        </button>
        <button type="button" className="btn btn--danger" onClick={fireUrgentError}>
          触发紧急错误（alert 插队）
        </button>
        <button type="button" className="btn btn--danger" onClick={fireErrorDuringPolite}>
          普通提示中插入急错误
        </button>
        <button type="button" className="btn" onClick={() => startRead(false)}>
          模拟分多次到达的读取（成功）
        </button>
        <button type="button" className="btn" onClick={() => startRead(true)}>
          模拟分多次到达的读取（失败）
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          onClick={clearTimers}
          disabled={readRunning === null}
        >
          停止未完成的模拟
        </button>
        <button type="button" className="btn btn--primary" onClick={onOpenPanel}>
          打开子面板
        </button>
      </div>
    </section>
  );
}
