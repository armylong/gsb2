import { MotionSettings } from './components/MotionSettings';
import { ScriptConsole } from './components/ScriptConsole';
import { StatusLedger } from './components/StatusLedger';
import { ViewsSection } from './examples/ViewsStage';
import { ExpandSection } from './examples/ExpandStage';
import { ToastSection } from './examples/ToastStage';
import { lab } from './lib/bridge';
import { EyeIcon, ResetIcon } from './components/Icons';

const NAV_ITEMS = [
  { href: '#settings', label: '动效设置' },
  { href: '#scripts', label: '演示脚本' },
  { href: '#example-views', label: '01 视图切换' },
  { href: '#example-expand', label: '02 展开内容' },
  { href: '#example-toast', label: '03 临时提示' },
  { href: '#ledger', label: '状态记录' },
];

export function App() {
  return (
    <div className="app">
      <a className="skip-link" href="#main">
        跳到主要内容
      </a>

      <header className="hero chrome-anim">
        <p className="hero__eyebrow">
          <EyeIcon size={15} />
          Reduced-Motion Parity Lab · React 18 + TypeScript + Vite · 纯本地
        </p>
        <h1>
          开了「减少动态效果」，
          <span className="hero__highlight">信息会不会少一截？</span>
        </h1>
        <p className="hero__lead">
          三组典型有状态交互 —— 视图切换、展开内容、临时提示 —— 每组都并排提供
          <strong>普通动效</strong>与<strong>减少动态</strong>两种显示，可同时触发、逐项对照。
          两栏共用同一份内容与动作协议，到达同一结果；右侧状态记录会告诉你每一步
          「什么时候已经可以继续操作」，连点、反向、中途切换的竞态都有证据可查。
        </p>
        <div className="hero__points" aria-label="本演示验证的要点">
          <span className="hero-point">✓ 两栏同内容同结果</span>
          <span className="hero-point">✓ 提示阅读时长均为 5.2s</span>
          <span className="hero-point">✓ 代际守卫拦截过期回调</span>
          <span className="hero-point">✓ 鼠标 / 键盘双通道</span>
          <span className="hero-point">✓ 4 串逐步脚本</span>
        </div>
      </header>

      <MotionSettings />

      <nav className="anchor-nav" aria-label="页面内导航">
        <div className="anchor-nav__inner">
          <ul className="anchor-nav__list">
            {NAV_ITEMS.map((item) => (
              <li key={item.href}>
                <a className="anchor-nav__link" href={item.href}>
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="btn btn--small btn--ghost anchor-nav__reset"
            onClick={() => lab.resetAll()}
            title="把六个栏位与探针全部恢复初始（不清空动效覆盖选择）"
          >
            <ResetIcon size={14} />
            全部恢复初始
          </button>
        </div>
      </nav>

      <main id="main" className="layout">
        <div className="layout-main">
          <ScriptConsole />
          <ViewsSection />
          <ExpandSection />
          <ToastSection />
        </div>
        <aside className="layout-side" aria-label="状态记录侧栏">
          <StatusLedger />
        </aside>
      </main>

      <footer className="footer">
        <div className="footer__grid">
          <div>
            <h2>这套演示在证明什么</h2>
            <p>
              动效剖面只改变运动参数（300/360/1600/240ms 过渡归零），不改变渲染内容、
              动作语义、状态落点和提示阅读时长。逻辑状态在操作瞬间按最后一次输入确定，
              所有动画完成通知携带代际令牌，过期即丢弃并写入记录 —— 所以减少动态不会少给信息。
            </p>
          </div>
          <div>
            <h2>本地运行</h2>
            <pre className="footer__code">{`npm install
npm run dev      # http://127.0.0.1:5173
npm run build    # 类型检查 + 生产构建
npm run selfcheck# 竞态引擎 / 队列确定性断言
npm run smoke    # Playwright 端到端冒烟（先 npm run preview）`}</pre>
          </div>
        </div>
        <p className="footer__fine">
          无后端、无外部网络请求；动效覆盖选择仅存于浏览器 localStorage。
          可在控制台使用 <code>window.__motionLab</code> 驱动与核对全部栏位。
        </p>
      </footer>
    </div>
  );
}
