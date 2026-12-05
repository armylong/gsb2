import { Card } from './ui'
import { LinkIcon, LockIcon, SplitIcon, UsersIcon } from './icons'

const RULES = [
  {
    icon: <UsersIcon width={16} height={16} />,
    title: '勾人参与',
    text: '内置 12 位不同熟悉度的假名同学和最近两轮记录；勾选谁，谁才进本轮名单。',
  },
  {
    icon: <LinkIcon width={16} height={16} />,
    title: '必同组 / 错开组',
    text: '可指定某两人今天一起；可圈一组必须错开的人。单数名单明确 1 人旁听，每人至多一组。',
  },
  {
    icon: <LockIcon width={16} height={16} />,
    title: '锁定后临时移人',
    text: '说定的一对可锁定（连位置一起固定）；移走一人重排时，其他能保住的组尽量保住。',
  },
  {
    icon: <SplitIcon width={16} height={16} />,
    title: '候选与重复可见',
    text: '一次列出评分最靠前的几种排法，每种都标明重复了哪些历史配对、谁拿到新位置。',
  },
]

export function RuleGuide() {
  return (
    <Card className="rule-guide" title="配对规则与排序口径（所有排法都按这套规则算）">
      <div className="rule-guide__grid">
        {RULES.map((r) => (
          <div className="rule-item" key={r.title}>
            <span className="rule-item__icon">{r.icon}</span>
            <div>
              <h3>{r.title}</h3>
              <p>{r.text}</p>
            </div>
          </div>
        ))}
      </div>
      <div className="rule-chain" aria-label="排序优先级">
        <span className="rule-chain__label">同分排序依次比较：</span>
        <span className="chain-step">① 保住上一版组数</span>
        <span className="chain-arrow">→</span>
        <span className="chain-step">② 历史重复对数更少</span>
        <span className="chain-arrow">→</span>
        <span className="chain-step">③ 没练过的位置机会更多</span>
        <span className="chain-arrow">→</span>
        <span className="chain-step">④ 起读位更熟练</span>
        <span className="chain-arrow">→</span>
        <span className="chain-step chain-step--seed">⑤ 抽签号稳定序</span>
      </div>
      <p className="rule-guide__note">
        相同名单、规则和起始抽签号会得到完全相同的候选顺序；抽签号只影响规则得分相同的排法之间的先后。
        候选只是演练，点「确认计入记录」后才进入历史，作为之后避开老组合的依据。
      </p>
    </Card>
  )
}
