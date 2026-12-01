import { useState } from 'react';

interface Props {
  rowCount: number;
  onJumpRow: (seq: number) => void;
  onLoadLegacy: () => void;
}

interface Step {
  title: string;
  detail: string;
  action?: { label: string; run: () => void };
}

/** 页面内置的分步复核清单, 覆盖六条需求中的可交互验证点 */
export function Checklist({ rowCount, onJumpRow, onLoadLegacy }: Props) {
  const [checked, setChecked] = useState<Record<number, boolean>>({});

  const steps: Step[] = [
    {
      title: '双层表头与同组续接',
      detail:
        '表头分两层: 上层三个版本系统(敦煌/辑佚/注疏), 下层出处列。把冻结列数加到 4, 可见「敦煌系统」被冻结边界切成同色两段, 分别带「续→ / ←续」标记。',
    },
    {
      title: '拖宽组内一列',
      detail:
        '拖任意列表头右缘的把手调宽该列, 表头与正文该列同步变宽、始终对齐; 再横向滚动, 冻结词条列留在左侧。',
    },
    {
      title: '跳到第 2000 行核对行高',
      detail:
        '点此按钮滚到第 2000 行(长句折行)。观察: 冻结区与滚动区同一行高度完全一致(单 <tr> 结构, 不存在左右串行), 双层表头仍吸顶对齐。',
      action: { label: '跳到第 2000 行', run: () => onJumpRow(2000) },
    },
    {
      title: '虚拟滚动 DOM 抽查',
      detail:
        '打开 DevTools Elements, 表格 <tbody> 里始终只有约一二十个 body-row(上下各是 spacer 行), 3000 行不会全部挂载; 快速拖滚动条也不白屏。',
    },
    {
      title: '窄窗口冻结降级',
      detail:
        '把浏览器窗口拖到很窄: 顶部出现黄色提示, 生效冻结列自动减少, 右侧可滚区始终保留至少 160px, 不会被冻结算完全挡完; 拉宽后自动恢复。',
    },
    {
      title: '键盘移动与矩形选择',
      detail:
        '点击表格获取焦点, 方向键在相邻单元格间移动; Shift+方向键选矩形区; 从冻结列按右箭头进入滚动区时目标格自动横向露出; Ctrl+C 复制为 TSV。',
    },
    {
      title: '隐藏列不进复制结果',
      detail:
        '在「列配置」里隐藏一列, 再选一块包含原位置的矩形区 Ctrl+C 粘到文本框: 隐藏列缺失, 行列不错位。',
    },
    {
      title: '筛选/排序后的焦点去向',
      detail:
        '先点中某词条, 再切换类别筛选或排序: 词条还在结果中则蓝色提示「焦点保持」并仍选中同一条; 被筛掉则黄色提示焦点落回的具体行。',
    },
    {
      title: '刷新恢复与旧配置迁移',
      detail:
        '调过列宽/次序/冻结数后刷新页面, 配置与滚动位置都恢复。点下方按钮写入 schema v2 旧配置并刷新, 旧次序/宽度/隐藏/pin 会自动迁移到 v3。',
      action: { label: '模拟载入 v2 旧配置并刷新', run: onLoadLegacy },
    },
    {
      title: '新增列的前向兼容',
      detail:
        '在 src/lib/sampleData.ts 的 COLUMNS 末尾临时加一列再刷新: 旧 localStorage 配置照常读取, 新列按默认次序追加, 不报错、不丢旧宽度。',
    },
  ];

  return (
    <aside className="checklist">
      <h2>页面复核清单</h2>
      <p className="checklist-sub">按顺序勾选, 当前结果集 {rowCount} 行</p>
      <ol>
        {steps.map((s, i) => (
          <li key={i} className={checked[i] ? 'done' : ''}>
            <label>
              <input
                type="checkbox"
                checked={!!checked[i]}
                onChange={(e) => setChecked((c) => ({ ...c, [i]: e.target.checked }))}
              />
              <span>
                <strong>{s.title}</strong>
                {s.detail}
                {s.action && (
                  <button className="step-action" onClick={s.action.run}>
                    {s.action.label}
                  </button>
                )}
              </span>
            </label>
          </li>
        ))}
      </ol>
    </aside>
  );
}
