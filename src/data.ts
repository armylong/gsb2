import type { SearchResult, SourceMarker } from './types'

/** 全量来源字典：优先级固定，阅读顺序由各排自己的数组决定 */
export const SOURCE_CATALOG: SourceMarker[] = [
  { id: 'official', label: '官网', priority: 1, badge: '认证' },
  { id: 'paper', label: '学术论文', priority: 2 },
  { id: 'news', label: '权威媒体报道', priority: 3 },
  { id: 'wiki', label: '百科词条', priority: 4 },
  { id: 'video', label: '视频解读合集', priority: 5 },
  { id: 'forum', label: '社区讨论', priority: 6 },
  { id: 'blog', label: '个人博客长文', priority: 7 },
  { id: 'gov', label: '政府公开信息', priority: 8 },
]

const byId = (id: string): SourceMarker => {
  const marker = SOURCE_CATALOG.find((item) => item.id === id)
  if (!marker) throw new Error(`未知来源: ${id}`)
  return marker
}

/** 第一排：跟随页面宽度。故意打乱优先级与阅读顺序 */
export const rowAMarkers: SourceMarker[] = [
  byId('blog'),
  byId('official'),
  byId('forum'),
  byId('paper'),
  byId('video'),
  byId('news'),
]

/** 第二排：由可拖侧栏控制，顺序和数量都不同 */
export const rowBMarkers: SourceMarker[] = [
  byId('gov'),
  byId('wiki'),
  byId('official'),
  byId('video'),
  byId('blog'),
]

/** “更新内容”按钮用的替换集合，验证展开状态与选择不受数据更新影响 */
export const rowAMarkersAlt: SourceMarker[] = [
  byId('paper'),
  byId('news'),
  byId('wiki'),
  byId('official'),
]

export const rowBMarkersAlt: SourceMarker[] = [
  byId('forum'),
  byId('gov'),
  byId('video'),
  byId('paper'),
  byId('blog'),
  byId('wiki'),
  byId('news'),
]

export const searchResults: SearchResult[] = [
  {
    id: 'r1',
    title:
      '城市低空物流网络的运营许可框架研究：基于多城市试点数据的比较分析与长期制度成本测算',
    sourceIds: ['official', 'paper', 'news'],
    snippet: '汇总七个试点城市的许可流程、空域协调成本与事故率数据。',
  },
  {
    id: 'r2',
    title: '一份超长标题的搜索结果，用来验证标题再长也不会被来源标记挤出可用空间',
    sourceIds: ['blog', 'forum', 'video', 'wiki'],
    snippet: '个人作者整理的落地经验，含社区问答与演示视频。',
  },
  {
    id: 'r3',
    title: '政府公开信息查询入口汇总',
    sourceIds: ['gov', 'official'],
    snippet: '按地区和部门分类的公开数据集与备案查询入口。',
  },
  {
    id: 'r4',
    title: '权威媒体关于相关行业标准修订的连续报道',
    sourceIds: ['news', 'paper'],
    snippet: '跟踪标准修订全过程，附专家解读和征求意见稿链接。',
  },
  {
    id: 'r5',
    title: '社区讨论：实际使用中遇到的坑与绕行方案',
    sourceIds: ['forum', 'blog'],
    snippet: '高赞回答整理了常见误区、配置模板和迁移步骤。',
  },
  {
    id: 'r6',
    title: '视频解读合集（含时间轴目录）',
    sourceIds: ['video'],
    snippet: '十二个短视频，按概念入门到进阶排好顺序。',
  },
]
