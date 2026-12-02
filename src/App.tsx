import { useEffect, useRef } from 'react';
import { MotionSettingsProvider } from './motion/MotionSettings';
import { SettingsPanel } from './components/SettingsPanel';
import { ScriptRunner } from './scripts/ScriptRunner';
import { CompareRig } from './components/CompareRig';
import { StatusLedger } from './components/StatusLedger';
import { Icon } from './components/Icon';
import { ledger } from './state/ledger';

function SiteHeader() {
  return (
    <header className="site-header">
      <span className="brand-mark" aria-hidden="true">
        <Icon name="columns" size={28} />
      </span>
      <div className="site-header__text">
        <h1>
          动效对照实验室 <span className="accent">减少动态，信息不减</span>
        </h1>
        <p className="site-header__sub">
          用同一套 React + TypeScript 状态机，把「视图切换、展开内容、临时提示」在普通动效与减少动态下并排跑一遍：
          同一结果、同样的阅读时间、可追溯的就绪记录，以及连点 / 反向 / 中途切换的竞态守卫。
        </p>
      </div>
      <div className="header-tags" aria-label="技术栈与特性">
        <span className="tag-pill tag-pill--indigo">React 18 · TypeScript</span>
        <span className="tag-pill">Vite 本地运行</span>
        <span className="tag-pill tag-pill--teal">令牌式竞态守卫</span>
        <span className="tag-pill">4 串分步脚本</span>
      </div>
    </header>
  );
}

function SiteFooter() {
  return (
    <footer className="site-footer">
      <span>
        本地演示：<code>npm run dev</code> 启动 · <code>npm run build</code> 类型检查 + 构建 ·{' '}
        <code>npm run selfcheck</code> 竞态引擎确定性自查
      </span>
      <span>所有状态仅保存在本页 / localStorage，无网络请求与后端。</span>
    </footer>
  );
}

export default function App() {
  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    ledger.push({
      example: 'system',
      side: 'global',
      kind: 'system',
      text: '实验室已就绪：3 组例子 × 普通/减少两栏。建议先运行「分步演示脚本」，或直接用每张卡片的同步工具条。',
    });
  }, []);

  return (
    <MotionSettingsProvider>
      <div className="app">
        <a className="skip-link" href="#main">
          跳到主要内容
        </a>
        <SiteHeader />
        <main id="main" tabIndex={-1}>
          <SettingsPanel />
          <ScriptRunner />
          <CompareRig example="views" />
          <CompareRig example="expand" />
          <CompareRig example="toast" />
          <StatusLedger />
        </main>
        <SiteFooter />
      </div>
    </MotionSettingsProvider>
  );
}
