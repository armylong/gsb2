import { XIcon } from './icons';

interface DemoGuideProps {
  onClose: () => void;
}

const STEPS = [
  {
    title: '① 勾一章，看真正会发的图',
    detail:
      '在「天气课 · 第一章」左侧勾选框点击。右侧清单立刻显示 9 张图；「水循环全景图」虽然在本章出现 2 次、在另一门课又出现 1 次，仍只列一条，点开可看到全部 3 处引用。',
  },
  {
    title: '② 整章之后再排除一小节',
    detail:
      '展开第一章，点小节 1.3 右侧的「排除」圆形按钮。清单里的山地迎风坡降雨会消失；再勾选「地球课 3.1 全球水循环」，它又回到清单，点开能看到「保留：地球课」与「排除：天气课 1.3」。',
  },
  {
    title: '③ 半选状态只看本分支',
    detail:
      '排除 1.3 后天气课第一章变成「半选」；即使地球课把同一张图勾上，这一章也不会变成整章已选。顶部输入「云」搜索，切到「只对搜索结果批量操作」，勾选/取消只影响命中的 3 处，看不到的 7 处选择保持不变。',
  },
  {
    title: '④ 后来追加的新卡',
    detail:
      '右上角切到「v1 原始 / v2 追加版」。用整章勾选的章节会自动收进 v2 新增的冰川融水、节水小贴士；而用搜索批量勾选的只保留当时命中的那几张。落到已排除小节 1.3 的新卡（水质检测记录表）保持排除。',
  },
  {
    title: '⑤ 两份草稿对比 + 撤回',
    detail:
      '切到草稿 B 勾「地球课 第三章」，点「对比 A / B」。同一张图两边都发但来源变了会标「来源变了」，点行可看两边每一处引用。任何批量改动后点「撤回」，树上的半选与右侧清单一起复原。',
  },
  {
    title: '⑥ 保存、重开、导出发送清单',
    detail:
      '点「保存草稿」写入本机浏览器，切换草稿后再「重新打开」即可复原。点「预览导出内容」或「发送清单 .md」：每张图列出保留来源、未采用来源，以及「整章跟随 / 固定清单」——老师一眼知道以后多一张会不会跟着发。',
  },
];

export function DemoGuide({ onClose }: DemoGuideProps) {
  return (
    <div className="drawer-layer" role="dialog" aria-modal="true" aria-label="演示脚本">
      <button type="button" className="drawer-scrim" aria-label="关闭" onClick={onClose} />
      <aside className="drawer drawer-wide">
        <header className="drawer-head">
          <span className="guide-mark">演</span>
          <div className="drawer-title">
            <h3>六步走完所有场景</h3>
            <p>全部为本地假数据，不需要后端</p>
          </div>
          <button type="button" className="drawer-close" aria-label="关闭" onClick={onClose}>
            <XIcon />
          </button>
        </header>
        <div className="drawer-body">
          <ol className="guide-list">
            {STEPS.map((step) => (
              <li key={step.title}>
                <h4>{step.title}</h4>
                <p>{step.detail}</p>
              </li>
            ))}
          </ol>
          <p className="drawer-tip">
            提示：卡片名带「新」标记的是 v2 追加内容；点右侧清单里的「×」可以一次把整张图从所有位置移除，也能撤回。
          </p>
        </div>
      </aside>
    </div>
  );
}
