import type { BlockData, FoldData } from '../types'

/**
 * 练习稿的全部文案。
 * 每个可选中的文本单元都是一个 BlockData；偏移锚点基于这里的 text，
 * 因此折叠展开、宽度变化、高亮重绘都不会让标注“找不到原文”。
 */

export const FOLDS: FoldData[] = [
  {
    id: 'fold-rules',
    title: '折叠说明 · 标注规则（点击标题展开 / 收起）',
    defaultOpen: false
  },
  {
    id: 'fold-hidden',
    title: '折叠说明 · 一段藏起来的原文（供“列表跳转”测试）',
    defaultOpen: false
  }
]

export const DRAFT_BLOCKS: BlockData[] = [
  {
    id: 'p-intro',
    tag: 'p',
    loc: '练习稿 · 开头',
    text: '这是一份写作练习稿，也是选区工具条的试验场。你可以用鼠标拖选任意一段文字：工具条会跟着真实选区出现，跨行、跨段都能贴住；点“标注”之后，原文会留下颜色，右侧列表里随时可以回到这一段。'
  },
  {
    id: 'h-1',
    tag: 'h2',
    loc: '练习稿 · 第一节',
    text: '一、把句子写“贴”在具体的地方'
  },
  {
    id: 'p-1',
    tag: 'p',
    loc: '练习稿 · 第一节',
    text: '好句子不是堆形容词，而是让读者看见那个具体的位置。写书店的午后，不要只说“店里很安静”，而要写“门铃在第三页书翻过去的时候才轻轻响了一声，柜台上的玻璃杯沿留着一圈刚擦过的水痕”。选区工具条也一样：它不该悬浮在屏幕中央，而要贴在你此刻选中的那几行旁边，选区一动，它就跟着动。'
  },
  {
    id: 'p-2',
    tag: 'p',
    loc: '练习稿 · 第一节',
    text: '这一段故意写得很长，在窄栏里会折成五六行。请试着从“请试着”后面的“从‘好句子”附近开始，一直拖到段末“跟着动”，形成一个跨越多行的选区。观察工具条：它的锚点取所有行矩形的并集，水平方向对齐选区中心，垂直方向优先落在选区上方；如果上方空间被当前栏或滚动框裁掉，它会自动翻到下方。'
  },
  {
    id: 'col-1',
    tag: 'p',
    loc: '正文 · 窄栏',
    text: '窄栏只有两百六十像素宽，是正文里的“侧边批注栏”。它不是滚动容器，但工具条的边界计算会把它当作当前栏。'
  },
  {
    id: 'col-2',
    tag: 'p',
    loc: '正文 · 窄栏',
    text: '在窄栏里选字时，工具条的水平范围会被夹在栏的左右内边距之间；如果工具条本身比栏还宽，水平方向退回到视口边界，垂直方向则继续判断上下空间。'
  },
  {
    id: 'col-3',
    tag: 'p',
    loc: '正文 · 窄栏',
    text: '拖动页面宽度滑块把稿面压到 360px，再在这一栏里选一段，所有定位都按当时的版面重新计算。'
  },
  {
    id: 'fold-rules-1',
    tag: 'p',
    foldId: 'fold-rules',
    loc: '折叠说明 · 标注规则',
    text: '标注规则一：每条标注保存的是“块 id + 字符偏移”，而不是易失的 DOM 节点。所以哪怕高亮把文本拆成了许多 span，偏移仍然能还原出原来的那段话。'
  },
  {
    id: 'fold-rules-2',
    tag: 'p',
    foldId: 'fold-rules',
    loc: '折叠说明 · 标注规则',
    text: '标注规则二：从右侧列表点击一条位于折叠段落里的标注时，演示页会先展开对应的折叠说明，等待版面完成重排，再滚动到原文并高亮，最后把工具条按展开后的版面重新定位。'
  },
  {
    id: 'fold-hidden-target',
    tag: 'p',
    foldId: 'fold-hidden',
    loc: '折叠说明 · 隐藏原文',
    text: '傍晚的雨停在七点一刻，我把这一句藏在折叠说明里：“伞尖滴下的水在门槛上排成一行，像谁临时写下的省略号。”它已经被预先标注成胭粉色，展开折叠、在右侧列表点它，就能看到完整的跳转与高亮流程。'
  },
  {
    id: 'box-head',
    tag: 'h3',
    loc: '独立滚动框 · 素材卡',
    text: '素材卡 · 这个框可以单独滚动'
  },
  {
    id: 'box-1',
    tag: 'p',
    sampleId: 'scroll-box',
    loc: '独立滚动框 · 素材卡',
    text: '这个框有自己的滚动条，页面本身不滚动时，框里的文字照样可以上下滚。在框内选中一段，工具条的遮挡边界取“选区所在裁剪链”的交集：最近的滚动框、外层容器、视口，三者共同决定可用矩形。'
  },
  {
    id: 'box-2',
    tag: 'p',
    sampleId: 'scroll-box',
    loc: '独立滚动框 · 素材卡',
    text: '试着在框内滚动到中段再选字，然后继续滚动框：工具条会通过捕获阶段的 scroll 监听实时跟随，不会停在旧坐标上。窗口缩放和稿面宽度变化触发的 ResizeObserver 也会让它重新计算位置。'
  },
  {
    id: 'box-3',
    tag: 'p',
    sampleId: 'scroll-box',
    loc: '独立滚动框 · 素材卡',
    text: '如果选区贴着框的上沿，工具条默认的上方位置会超出裁剪边界，定位算法检测到上方放不下整条工具条时，会把方向翻到选区下方，并把小箭头一起换到上边缘。'
  },
  {
    id: 'box-4',
    tag: 'p',
    sampleId: 'scroll-box',
    loc: '独立滚动框 · 素材卡',
    text: '素材三：老邮局的柜台后面挂着一排钥匙，每把钥匙上系着牛皮纸标签，标签上的字被手指磨得发亮。'
  },
  {
    id: 'box-5',
    tag: 'p',
    sampleId: 'scroll-box',
    loc: '独立滚动框 · 素材卡',
    text: '素材四：雨后天台的积水里漂着两片梧桐叶，一片顺时针转，一片逆时针转，谁也没有先离开。'
  },
  {
    id: 'box-6',
    tag: 'p',
    sampleId: 'scroll-box',
    loc: '独立滚动框 · 素材卡',
    text: '素材五：夜班公交的最后一排永远坐着同一个人，车窗上映出的路灯一颗一颗往后退，像在给这句话打节拍。'
  },
  {
    id: 'p-end',
    tag: 'p',
    loc: '练习稿 · 结尾',
    text: '往下还有两个专门的压力样例：一个是很窄的两层滚动，一个是贴着容器底部的跨行段落。把稿面宽度拖到最窄，再分别在两个样例里选字，工具条在翻向、夹取和停靠退路下都应当保持可用。'
  }
]

/** 样例 A：很窄的两层滚动 */
export const NESTED_BLOCKS: BlockData[] = [
  {
    id: 'na-outer-1',
    tag: 'p',
    sampleId: 'sample-nested',
    loc: '样例A · 外层窄栏',
    text: '第一层（外层）：这个窄栏宽约 240px，内容比框高，自己可以上下滚动。它同时是内层小框的裁剪祖先。'
  },
  {
    id: 'na-outer-2',
    tag: 'p',
    sampleId: 'sample-nested',
    loc: '样例A · 外层窄栏',
    text: '在外层滚动时，内层框和其中的选区矩形一起移动，工具条同样要跟随。'
  },
  {
    id: 'na-inner-1',
    tag: 'p',
    sampleId: 'sample-nested',
    loc: '样例A · 内层滚动框',
    text: '第二层（内层）：这是一个更矮的独立滚动框，选区在这里。'
  },
  {
    id: 'na-inner-2',
    tag: 'p',
    sampleId: 'sample-nested',
    loc: '样例A · 内层滚动框',
    text: '内层框高度只有一百四十像素，在它顶部选一行，上方几乎没有空间，工具条应翻到下方。'
  },
  {
    id: 'na-inner-code',
    tag: 'p',
    nowrap: true,
    sampleId: 'sample-nested',
    loc: '样例A · 内层滚动框',
    text: 'clip-intersection: innerRect ∩ outerRect ∩ viewport; fallback=dock'
  },
  {
    id: 'na-inner-3',
    tag: 'p',
    sampleId: 'sample-nested',
    loc: '样例A · 内层滚动框',
    text: '这一行可以横向滚动。选中这一长串符号时，工具条比内层框还宽，水平方向会夹到视口，垂直空间不够时进入停靠模式。'
  },
  {
    id: 'na-inner-4',
    tag: 'p',
    sampleId: 'sample-nested',
    loc: '样例A · 内层滚动框',
    text: '停靠模式是清楚的退路：工具条变成贴在当前边界底部的独立条，并显示“空间不足，已停靠”的说明，关闭按钮始终可用。'
  },
  {
    id: 'na-outer-3',
    tag: 'p',
    sampleId: 'sample-nested',
    loc: '样例A · 外层窄栏',
    text: '外层底部文字：两层滚动都试过之后，回到页面整体滚动再选一次，定位边界会自动换回视口与当前栏。'
  }
]

/** 样例 B：靠底部的跨行文字 */
export const BOTTOM_BLOCKS: BlockData[] = [
  {
    id: 'sb-top-1',
    tag: 'p',
    sampleId: 'sample-bottom',
    loc: '样例B · 底部跨行样例',
    text: '框内上方是引导文字，把视线和滚动位置让给底部那段。这个框高 440px，使用纵向弹性布局把目标段落压在底边。'
  },
  {
    id: 'sb-top-2',
    tag: 'p',
    sampleId: 'sample-bottom',
    loc: '样例B · 底部跨行样例',
    text: '建议先点演示控制条里的“跳到样例 B”，让样例出现在视口中部；再拖动宽度滑块到 360px，观察底部段落折行数量变化后工具条的重新贴附。'
  },
  {
    id: 'sb-target',
    tag: 'p',
    sampleId: 'sample-bottom',
    loc: '样例B · 框底跨行段',
    text: '这是特意放在框底、并且必然跨越多行的目标段落：清晨的练习稿摊在窗边，第一行写得太用力，纸背透出深蓝色的印子；第二行改了三次，把“很好”换成“门铃轻响”；最后一行停在半句上，留给他自己补完。请从“清晨的练习稿”拖选到段末“补完”，选区矩形的并集贴着框的底边，工具条会计算上方与下方各自还剩多少空间，再决定贴在上沿还是翻到下沿；即使稿面窄到每行只有十几个字，标注、列表回看和键盘操作仍然全部可用。'
  }
]

/** 按 id 取纯文本（用于构造预置标注） */
export const BLOCK_TEXT: Record<string, string> = Object.fromEntries(
  [...DRAFT_BLOCKS, ...NESTED_BLOCKS, ...BOTTOM_BLOCKS].map((b) => [b.id, b.text])
)
