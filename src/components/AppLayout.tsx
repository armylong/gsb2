import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation, useOutletContext } from 'react-router-dom'
import { homePath, plaquePath, zonePath } from '../routes/paths'
import { zones } from '../data/sampleData'

interface ShellContext {
  headingRef: React.RefObject<HTMLHeadingElement>
}

/**
 * 全站外壳:
 * - 侧栏在小屏默认收起, 抽屉式打开; 主内容不依赖侧栏也能点到链接里的目标
 * - 每次路由变化把焦点移到主标题(headingRef), 后退前进都能感知页面切换
 */
export default function AppLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const location = useLocation()

  useEffect(() => {
    setSidebarOpen(false) // 路由一变就收起侧栏, 小屏直接露出目标内容
  }, [location.pathname])

  useEffect(() => {
    // 等子页面把标题渲染出来再聚焦
    const t = window.setTimeout(() => headingRef.current?.focus(), 0)
    return () => window.clearTimeout(t)
  }, [location.pathname])

  return (
    <div className="app-shell">
      <button
        type="button"
        className="sidebar-toggle"
        aria-expanded={sidebarOpen}
        onClick={() => setSidebarOpen((v) => !v)}
      >
        {sidebarOpen ? '收起菜单 ✕' : '展开菜单 ☰'}
      </button>

      {sidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label="展区导航">
        <h1>园林牌匾馆</h1>
        <p className="subtitle">本地演示 · 假资料样例库</p>

        <NavLink to={homePath()} className="nav-link" end>
          首页 / 演示链接
        </NavLink>

        <div className="nav-group-title">展区</div>
        {zones.map((z) => (
          <NavLink key={z.id} to={zonePath(z.id)} className="nav-link">
            {z.name}
          </NavLink>
        ))}

        <div className="nav-group-title">特殊样例直达</div>
        <NavLink to={plaquePath('tingyu')} className="nav-link">
          慢加载件 · 听雨
        </NavLink>
        <NavLink to={plaquePath('jianshan-old')} className="nav-link">
          老链接 · 已移动
        </NavLink>
        <NavLink to={plaquePath('canglang-retired')} className="nav-link">
          老链接 · 已撤下
        </NavLink>
      </aside>

      <main className="main">
        <div className="main-inner">
          <Outlet context={{ headingRef } satisfies ShellContext} />
        </div>
      </main>
    </div>
  )
}

export function useHeadingRef() {
  return useOutletContext<ShellContext>().headingRef
}
