import { engine } from '../useEngine';

export function CrashOverlay() {
  return (
    <div className="crash-overlay">
      <div className="crash-box">
        <h2>窗口连接已中断（模拟）</h2>
        <p className="muted">
          本窗口的心跳、续租与状态同步都已停止，界面冻结。<br />
          另一个窗口会在租约到期后接手。点击下方按钮模拟这个窗口后来恢复。
        </p>
        <button className="primary" onClick={() => engine.recover()}>恢复连接</button>
      </div>
    </div>
  );
}
