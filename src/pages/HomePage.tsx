import { Link } from 'react-router-dom'
import { useHeadingRef } from '../components/AppLayout'
import ShareButton from '../components/ShareButton'
import { zones } from '../data/sampleData'
import { useCopyLink } from '../hooks/useCopyLink'
import {
  comparePath,
  plaquePath,
  zonePath,
} from '../routes/paths'

interface DemoRow {
  label: string
  desc: string
  path: string
}

// 可直接复制粘贴到新窗口的链接: 覆盖正常件 / 对照组合 / 移动 / 撤下 / 查无 / 慢加载
function buildDemoRows(): DemoRow[] {
  return [
    {
      label: '正常单件',
      desc: '中部展区「远香堂」',
      path: plaquePath('yuanxiangtang'),
    },
    {
      label: '对照组合',
      desc: '两块横匾并排查看, 链接固定到这一对',
      path: comparePath('yuanxiangtang', 'liuyun'),
    },
    {
      label: '慢加载件',
      desc: '约 1.8 秒才返回, 适合快速后退验证焦点不被抢走',
      path: plaquePath('tingyu'),
    },
    {
      label: '老链接 · 已移动',
      desc: '资料已移到西部展区, 页面说明原状态并可跳新位置',
      path: plaquePath('jianshan-old'),
    },
    {
      label: '老链接 · 已撤下',
      desc: '撤展送修, 只保留登记信息和返回展区入口',
      path: plaquePath('canglang-retired'),
    },
    {
      label: '查无此物',
      desc: '不存在的 id, 给出说明而不是白屏',
      path: plaquePath('no-such-plaque'),
    },
    {
      label: '展区 + 展示选项',
      desc: '?view=compact 会随链接带给打开的人',
      path: zonePath('central', 'compact'),
    },
  ]
}

export default function HomePage() {
  const headingRef = useHeadingRef()
  const { copied, copy } = useCopyLink()
  const origin = window.location.origin
  const rows = buildDemoRows()

  return (
    <>
      <h1 ref={headingRef} tabIndex={-1} className="page-title route-heading">
        园林牌匾馆 · 本地演示
      </h1>
      <p className="page-desc">
        一组虚构的园林牌匾资料。所有链接都是真实路由, 复制后可在新窗口重开; 浏览器前进后退会恢复当时的选项与列表位置。
      </p>

      <h2>展区</h2>
      <div className="home-cards">
        {zones.map((z) => (
          <Link key={z.id} to={zonePath(z.id)} className="card">
            <p className="plaque-title">{z.name}</p>
            <div className="meta">{z.intro}</div>
          </Link>
        ))}
      </div>

      <h2 style={{ marginTop: 32 }}>可直接粘贴访问的链接</h2>
      <p className="page-desc">
        点「复制完整网址」, 粘贴到新浏览器窗口即可验证。移动与撤下的样例都在里面。
      </p>
      <div className="demo-links">
        {rows.map((r) => (
          <div className="demo-link-row" key={r.path}>
            <span className="row-label">{r.label}</span>
            <code title={r.desc}>
              {origin}
              {r.path}
            </code>
            <button type="button" className="btn" onClick={() => copy(r.path)}>
              {copied ? '已复制' : '复制完整网址'}
            </button>
            <Link to={r.path} className="btn">
              直接打开
            </Link>
          </div>
        ))}
      </div>

      <h2 style={{ marginTop: 32 }}>验证要点</h2>
      <ul className="page-desc" style={{ paddingLeft: 20, lineHeight: 2 }}>
        <li>从展区长列表点开单件, 浏览器后退回到原来的滚动位置; 换成紧凑排版后链接里带 ?view=, 分享给别人也是同一排版。</li>
        <li>在单件页点「加入对照」进入对照页, 前进后退恢复当时选中的两件; 同展区「上一件/下一件」后退直接回列表, 跨展区跳来的后退回上一页。</li>
        <li>私人记号只存在本机, 列表上的小圆点和记号文字都不会出现在分享链接里。</li>
        <li>打开「听雨」后立刻按后退, 旧请求约 1.8 秒后才回来, 但不会覆盖你已经回到的页面。</li>
      </ul>

      <div style={{ marginTop: 18 }}>
        <ShareButton path={window.location.pathname} label="复制本页链接" />
      </div>
    </>
  )
}
