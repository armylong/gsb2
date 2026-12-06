import { useCallback, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useAnnouncer } from './announcer/useAnnouncer';
import type { StatusMessage } from './announcer/types';
import { LiveRegions } from './components/LiveRegions';
import { StatusMirror } from './components/StatusMirror';
import { LogPanel } from './components/LogPanel';
import { ControlPanel } from './components/ControlPanel';
import { SubPanel } from './components/SubPanel';
import { DemoPlayer } from './components/DemoPlayer';
import { DEMO_SCRIPT } from './demo/script';

export default function App() {
  const announcer = useAnnouncer();
  const [panelOpen, setPanelOpen] = useState(false);
  const openTriggerRef = useRef<HTMLButtonElement | null>(null);

  const ingest = useCallback(
    (message: StatusMessage) => announcer.ingest(message),
    [announcer],
  );

  const openPanel = useCallback(() => {
    openTriggerRef.current = document.activeElement as HTMLButtonElement;
    announcer.setScope('panel');
    setPanelOpen(true);
  }, [announcer]);

  const closePanel = useCallback(() => {
    // flushSync 保证 dialog 先从 DOM 卸载，再归还焦点，
    // 否则 overlay 卸载与 focus 同帧时部分浏览器会把焦点丢给 body。
    flushSync(() => {
      setPanelOpen(false);
      announcer.setScope('main');
    });
    // 关闭后焦点回到触发按钮，主页面后续提示照常可达。
    // 下一帧再确认一次，兼容个别浏览器在 overlay 卸载帧末的焦点重置。
    const trigger = openTriggerRef.current;
    trigger?.focus();
    requestAnimationFrame(() => {
      if (document.activeElement !== trigger) trigger?.focus();
    });
  }, [announcer]);

  const playStep = useCallback(
    (index: number) => {
      const step = DEMO_SCRIPT[index];
      if (step.scope) {
        if (step.scope === 'panel') {
          openPanel();
        } else {
          closePanel();
        }
      }
      step.messages?.forEach((m) => {
        const { ...msg } = m;
        announcer.ingest(msg as StatusMessage);
      });
    },
    [announcer, openPanel, closePanel],
  );

  const replay = useCallback(() => {
    setPanelOpen(false);
    announcer.reset();
  }, [announcer]);

  return (
    <div className="page">
      {/* 真实的无障碍状态区域：视觉隐藏，读屏可访问，首屏即存在 */}
      <LiveRegions
        politeItems={announcer.politeItems}
        assertiveItems={announcer.assertiveItems}
      />

      <header className="page__header">
        <h1>无障碍状态消息播报练习</h1>
        <p className="subtitle">
          键盘焦点始终留在你正在操作的按钮上；所有反馈通过页面真实的
          <code> role="status"</code>（polite）与<code> role="alert"</code>
          （assertive）区域发给读屏。
        </p>
      </header>

      <main className="layout">
        <div className="layout__left">
          <ControlPanel
            scope={announcer.scope}
            onIngest={ingest}
            onOpenPanel={openPanel}
          />
          <StatusMirror
            politeItems={announcer.politeItems}
            assertiveItems={announcer.assertiveItems}
          />
          <LogPanel logs={announcer.logs} onClear={announcer.clearLogs} />
        </div>
        <div className="layout__right">
          <DemoPlayer
            onPlayStep={playStep}
            onReplay={replay}
            onReset={replay}
          />
          <section className="card" aria-label="键盘与读屏核对步骤">
            <h2>核对步骤（桌面浏览器 + 读屏）</h2>
            <Checklist />
          </section>
        </div>
      </main>

      {panelOpen && <SubPanel onClose={closePanel} onIngest={ingest} />}
    </div>
  );
}

function Checklist() {
  return (
    <ol className="checklist">
      <li>
        打开读屏（Windows：NVDA；macOS：VoiceOver，<kbd>Cmd</kbd>+<kbd>F5</kbd>），
        用 <kbd>Tab</kbd> 把焦点放在“一口气来三条普通提示”按钮上，按
        <kbd> Enter</kbd>：应听到三句合并为一次播报，焦点不离开按钮。
      </li>
      <li>
        焦点不动，按 <kbd>Tab</kbd> 到“普通提示中插入急错误”并触发：
        普通提示进 polite 队列，错误经 alert 立即插播。
      </li>
      <li>
        触发“读取（成功）”：20%、60%、完成依次播报；若同值进度重复到达，
        读屏保持安静（记录区显示“重复去重”）；完成后迟到的 60% 不再发声（“过期丢弃”）。
      </li>
      <li>
        打开子面板，焦点应进入“关闭面板”按钮；在面板内触发消息只播报 panel 内容；
        此时用演示第⑩步制造主页面消息，应完全安静。<kbd>Esc</kbd> 关闭面板，
        焦点回到打开按钮，暂缓的主页面消息此时补播。
      </li>
      <li>
        不开读屏也能核对：直接看“发送记录”的到达时间、处理结果（合并/去重/丢弃/暂缓）
        与实际写入的区域列。
      </li>
    </ol>
  );
}
