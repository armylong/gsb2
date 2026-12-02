interface ShortcutHelpProps {
  onClose: () => void;
}

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: '移动与选中',
    items: [
      ['↑ ↓ ← →', '逐格移动，跨批次分组时选中保持可见'],
      ['Tab / Shift+Tab', '跳到下一个 / 上一个可录入单元格（跨行、跨组）'],
      ['Home / End', '行首 / 行尾'],
      ['Ctrl/Cmd + Home/End', '整单第一行 / 最后一行'],
      ['PageUp / PageDown', '按当前页大小翻页，选中行跟随'],
      ['[ / ]', '跳到上一个 / 下一个批次分组的首行'],
    ],
  },
  {
    title: '录入',
    items: [
      ['直接键入', '在当前格开始编辑，原值整体替换'],
      ['F2 / Enter', '编辑当前格（保留原值）'],
      ['Enter / Shift+Enter', '提交并下移 / 上移'],
      ['Tab / Shift+Tab', '提交并右移到下一个可录入列'],
      ['Esc', '放弃本次编辑'],
      ['Delete', '清空备注列'],
    ],
  },
  {
    title: '批量与更正',
    items: [
      ['Ctrl/Cmd + V', '粘贴剪贴板表格，先看预览再应用'],
      ['Ctrl/Cmd + K', '打开粘贴面板（手工粘贴）'],
      ['Ctrl/Cmd + Z', '撤销上一次录入 / 粘贴 / 更正 / 筛选变更'],
      ['Ctrl/Cmd + Shift + Z', '重做'],
    ],
  },
];

export function ShortcutHelp({ onClose }: ShortcutHelpProps) {
  return (
    <section className="help-strip" aria-label="快捷键说明">
      <button type="button" className="ghost tiny close" onClick={onClose} aria-label="收起快捷键说明">
        ✕
      </button>
      {GROUPS.map((group) => (
        <div key={group.title} className="help-group">
          <h3>{group.title}</h3>
          <dl>
            {group.items.map(([key, text]) => (
              <div key={key}>
                <dt>
                  <kbd>{key}</kbd>
                </dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}
