import { useState } from 'react';

const STEPS: { title: string; detail: string }[] = [
  {
    title: '① 滚动 + 框选（自动翻页）',
    detail:
      '在卡片空白处按住左键往下拖，指针贴到滚动区下边缘（约 72px）会自动向下滚；滚过的卡按真实区域进选。按住 Shift/⌃/⌘ 拖为加选，Alt 拖为反选。',
  },
  {
    title: '② 验证起点滚出屏幕仍可识别',
    detail: '让拖框起点完全滚出视口后继续拖，框选仍以内容坐标累计；松手前按 Esc 会取消并恢复按下前状态，松手才正式落定。',
  },
  {
    title: '③ 反复经过不反复切换',
    detail: '同一轮拖框来回扫过同一批卡：替换模式只认“是否碰过”，反选模式在第一次碰到时冻结快照，因此不会来回跳。',
  },
  {
    title: '④ 筛选 + 排序，选择按身份保留',
    detail: '勾选/取消类别或切换排序，已选集合不随位置变化；摘要里显示“当前隐藏 N 张”。若拖框进行到一半改条件，会按旧布局先落定并弹提示。',
  },
  {
    title: '⑤ 恢复筛选，验证结果回归',
    detail: '重新勾回被关掉的类别，隐藏的已选卡原样出现且仍选中；再试两种导出：只取可见已选、取全部已选。',
  },
  {
    title: '⑥ 键盘与单项操作',
    detail: '聚焦列表后方向键移动（上下按列跳），空格切换、Shift+方向键扩展连续范围（含未渲染的卡）、⌃A 全选可见；卡片右上角圆圈可单独切换，单击卡片不启动框选。',
  },
];

export function DemoGuide() {
  const [open, setOpen] = useState(true);
  return (
    <section className="guide">
      <button type="button" className="guide__toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? '收起演示流程' : '展开演示流程'}
      </button>
      {open && (
        <ol className="guide__list">
          {STEPS.map((s) => (
            <li key={s.title}>
              <strong>{s.title}</strong>
              <span>{s.detail}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
