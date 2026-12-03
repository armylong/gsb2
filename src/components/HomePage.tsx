import { store, useAppState } from '../store';
import { openPalette } from '../palette';
import { navigate } from '../router';
import { HOME_SCHEDULE, PAGE_LIST } from '../data/docs';
import { quickRun } from '../quick';

const STATS = [
  { value: '128', label: '在籍会员' },
  { value: '6', label: '台账设备' },
  { value: '12', label: '本周课程' },
  { value: '10', label: '说明文档页' },
];

/** 示例页一：工坊总览。排程阅读状态是真实的页面交互，可被面板命令驱动。 */
export function HomePage() {
  const home = useAppState().home;
  const readCount = HOME_SCHEDULE.filter((s) => home.scheduleRead[s.id]).length;

  const toggleRead = (id: string) => {
    store.set((s) => ({ home: { scheduleRead: { ...s.home.scheduleRead, [id]: !s.home.scheduleRead[id] } } }));
  };

  return (
    <div className="home-page">
      <section className="home-hero">
        <div className="home-hero-copy">
          <div className="eyebrow">WORKSHOP GUIDE · 匠造工坊说明站</div>
          <h1>页面很多，<span className="accent-text">一条命令</span>就到。</h1>
          <p>
            10 个文档页、几十条命令分散在导航三层之下。记住一两个字就够了——
            按 <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd> 打开快捷命令面板，用键盘找到并执行，
            本站命令即时响应，目录结果带延迟与失败样例，旧搜索绝不会覆盖新结果。
          </p>
          <div className="home-hero-actions">
            <button type="button" className="btn btn-primary btn-lg" onClick={() => openPalette()}>
              <span>⚡</span> 打开快捷命令面板 <kbd>⌘K</kbd>
            </button>
            <button type="button" className="btn btn-ghost btn-lg" onClick={() => store.set({ helpOpen: true })}>
              查看快捷键与演示
            </button>
          </div>
          <div className="hero-keyhint">也可以点击顶栏右侧的「快捷命令」按钮，或左侧导航底部的面板入口。</div>
        </div>
        <div className="home-hero-card" aria-hidden="true">
          <div className="fake-palette">
            <div className="fake-palette-bar"><span className="fake-dot" /><span className="fake-dot" /><span className="fake-dot" /><span className="fake-input">搜索命令…</span><kbd>⌘K</kbd></div>
            <div className="fake-row is-active"><span className="fake-icon">🏠</span><span className="fake-line"><b>前往：设备管理</b><i>本站常用</i></span><span className="fake-enter">↵</span></div>
            <div className="fake-row"><span className="fake-icon">🌗</span><span className="fake-line"><b>切换深色 / 浅色主题</b><i>本站常用</i></span></div>
            <div className="fake-row"><span className="fake-icon">📚</span><span className="fake-line"><b>导出手册</b><i className="fake-badge-dir">目录 · 社区</i></span></div>
          </div>
        </div>
      </section>

      <section className="stat-row" aria-label="工坊概览数据">
        {STATS.map((s) => (
          <div className="stat-card" key={s.label}>
            <div className="stat-value">{s.value}</div>
            <div className="stat-label">{s.label}</div>
          </div>
        ))}
      </section>

      <div className="home-grid">
        <section className="card schedule-card" id="sec-schedule">
          <div className="card-head">
            <div>
              <h2>📅 今日排程</h2>
              <p>点击圆点或用面板命令更新阅读状态（当前 {readCount}/{HOME_SCHEDULE.length} 已读）</p>
            </div>
            <div className="card-actions">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void quickRun({ type: 'home-mark-all-read' }, '排程已读')}>
                全部标已读
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void quickRun({ type: 'home-reset-read' }, '重置排程')}>
                重置
              </button>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => void quickRun({ type: 'home-copy-duty' }, '复制值班表')}>
                复制值班表
              </button>
            </div>
          </div>
          <div className="read-progress"><span style={{ width: `${(readCount / HOME_SCHEDULE.length) * 100}%` }} /></div>
          <ul className="schedule-list">
            {HOME_SCHEDULE.map((item) => {
              const read = Boolean(home.scheduleRead[item.id]);
              return (
                <li key={item.id} className={`schedule-item${read ? ' is-read' : ''}`}>
                  <button
                    type="button"
                    className={`read-toggle${read ? ' is-checked' : ''}`}
                    aria-pressed={read}
                    aria-label={read ? `标记 ${item.title} 为未读` : `标记 ${item.title} 为已读`}
                    onClick={() => toggleRead(item.id)}
                  >
                    {read ? '✓' : ''}
                  </button>
                  <div className="schedule-time">{item.time}</div>
                  <div className="schedule-main">
                    <div className="schedule-title">{item.title}</div>
                    <div className="schedule-meta">📍 {item.location} · 👷 {item.owner}</div>
                  </div>
                  <span className={`read-tag${read ? ' is-read' : ''}`}>{read ? '已读' : '未读'}</span>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="card demo-card" id="sec-demo">
          <div className="card-head">
            <div>
              <h2>🧪 命令面板验收台</h2>
              <p>每个按钮都对应一条可在面板里搜到的命令，建议按顺序试一遍</p>
            </div>
          </div>
          <div className="demo-actions">
            <button type="button" className="demo-btn demo-btn-primary" onClick={() => void quickRun({ type: 'race-demo' }, '竞态演示')}>
              <span className="demo-btn-icon">⏱️</span>
              <span><b>运行竞态演示</b><small>慢查询 2.6s 先发，0.7s 后改发快查询；看时序日志里的「丢弃」记录</small></span>
            </button>
            <button type="button" className="demo-btn" onClick={() => openPalette('导出手册')}>
              <span className="demo-btn-icon">📚</span>
              <span><b>对比同名命令「导出手册」</b><small>本站=打印/PDF；目录=创建社区导出任务，出处徽标不同</small></span>
            </button>
            <button type="button" className="demo-btn" onClick={() => openPalette('失败')}>
              <span className="demo-btn-icon">🧯</span>
              <span><b>触发目录失败样例</b><small>查询词含「失败」即模拟目录报错，可只重试目录</small></span>
            </button>
            <button type="button" className="demo-btn" onClick={() => void quickRun({ type: 'directory-fault-toggle' }, '目录故障开关')}>
              <span className="demo-btn-icon">🔌</span>
              <span><b>切换目录故障开关</b><small>全局模拟目录宕机；本站命令与最近执行始终可用</small></span>
            </button>
          </div>
        </section>
      </div>

      <section className="sitemap-section" id="sec-sitemap">
        <div className="section-head">
          <h2>🗂️ 文档导航（{PAGE_LIST.length} 页）</h2>
          <p>这就是「页面挺多」的说明站——但在面板里，它们只是一次输入的距离。</p>
        </div>
        <div className="sitemap-grid">
          {PAGE_LIST.map((page) => (
            <button key={page.id} type="button" className="sitemap-card" onClick={() => navigate(page.id)}>
              <span className="sitemap-icon" aria-hidden="true">{page.icon}</span>
              <span className="sitemap-text">
                <b>{page.title}</b>
                <small>{page.summary}</small>
                <em>{page.group}</em>
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
