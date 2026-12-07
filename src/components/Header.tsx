import { useWorkbench } from '../state/WorkbenchContext';
import { IconRecord, IconSwap, IconShield, IconAlert } from './icons';

const SCENARIO_TAGS: Record<string, { text: string; tone: string }> = {
  'swap-pair': { text: '两项对调', tone: 'swap' },
  'three-cycle-fail': { text: '中途失败', tone: 'fail' },
  'case-collision': { text: '大小写冲突', tone: 'case' },
  'free-play': { text: '自由练习', tone: 'free' },
};

export function Header() {
  const { view, setView, records, caseMode, setCaseMode, toast } = useWorkbench();
  return (
    <>
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">
            <IconSwap width={20} height={20} />
          </div>
          <div className="brand-text">
            <span className="brand-title">改名练习台 · Rename Lab</span>
            <span className="brand-sub">编辑部课件插图批量改名演练 · 目录与文件均为假数据，不触碰电脑文件</span>
          </div>
        </div>

        <nav className="header-nav" aria-label="主导航">
          <button className={`nav-btn ${view === 'bench' ? 'active' : ''}`} onClick={() => setView('bench')}>
            <IconSwap width={15} height={15} />
            练习台
          </button>
          <button className={`nav-btn ${view === 'records' ? 'active' : ''}`} onClick={() => setView('records')}>
            <IconRecord width={15} height={15} />
            练习记录
            {records.length > 0 && <span className="nav-count">{records.length}</span>}
          </button>
        </nav>

        <div className="header-spacer" />

        <div className="case-switch" title="模拟目录的大小写规则：决定冲突判定与大小写改名是否需要临时中转">
          <span className="case-label-text">目录大小写规则</span>
          <div className="seg" role="group" aria-label="目录大小写规则">
            <button
              className={caseMode === 'sensitive' ? 'active' : ''}
              onClick={() => setCaseMode('sensitive')}
              title="区分大小写：Case.png 与 case.png 是两个名字"
            >
              区分大小写
            </button>
            <button
              className={caseMode === 'insensitive' ? 'active' : ''}
              onClick={() => setCaseMode('insensitive')}
              title="不区分大小写（Windows /  macOS 默认卷）：Case.png 与 case.png 视为同名"
            >
              不区分
            </button>
          </div>
        </div>

        <span className="fake-badge">
          <IconShield width={14} height={14} />
          纯浏览器模拟
        </span>
      </header>

      {toast && (
        <div className="toast-wrap" key={toast.id}>
          <div className={`toast ${toast.tone}`} role="status">
            {toast.tone === 'error' ? <IconAlert width={17} height={17} style={{ flex: '0 0 auto', marginTop: 1 }} /> : null}
            <span>{toast.message}</span>
          </div>
        </div>
      )}
    </>
  );
}

export function ScenarioBar() {
  const { scenarios, scenarioId, loadScenario } = useWorkbench();
  return (
    <div className="scenario-bar" role="tablist" aria-label="内置示例场景">
      {scenarios.map((s) => {
        const tag = SCENARIO_TAGS[s.id] ?? { text: '示例', tone: 'free' };
        const active = s.id === scenarioId;
        return (
          <button
            key={s.id}
            className={`scenario-chip ${active ? 'active' : ''}`}
            onClick={() => loadScenario(s.id)}
            title={s.description}
            role="tab"
            aria-selected={active}
          >
            <span className="scenario-chip-title">
              <span className="chip-tag">{tag.text}</span>
              {s.title}
            </span>
            <span className="scenario-chip-desc">{s.description}</span>
          </button>
        );
      })}
    </div>
  );
}
