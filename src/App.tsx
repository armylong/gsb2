import { useState } from 'react';
import type { Node } from './split/types';
import {
  applyDividerDrag,
  genId,
  swapPanes,
  toggleCollapseInSplit,
  togglePaneCollapse,
  updateSplit,
} from './split/layout';
import { deserialize, mergeMissing, serialize } from './split/persistence';
import type { SavedNode } from './split/persistence';
import { SplitRoot } from './split/SplitView';
import type { SplitHandlers } from './split/SplitView';
import { PaneStateProvider } from './panes/PaneStateContext';
import { REGISTRY } from './panes/registry';

const pane = (paneId: string) => ({ kind: 'pane' as const, id: genId(), paneId });
const child = (node: Node, size = 1) => ({ node, size, savedSize: size, collapsed: false });

/** 默认布局：三层嵌套 —— 根（左右）→ 右侧（上下）→ 上层（左右） */
function defaultLayout(): Node {
  return {
    kind: 'split',
    id: genId(),
    dir: 'row',
    children: [
      child(pane('docs'), 1),
      child(
        {
          kind: 'split',
          id: genId(),
          dir: 'column',
          children: [
            child(
              {
                kind: 'split',
                id: genId(),
                dir: 'row',
                children: [child(pane('diagram'), 1.4), child(pane('params'), 1)],
              },
              1.6,
            ),
            child(
              {
                kind: 'split',
                id: genId(),
                dir: 'row',
                children: [child(pane('log'), 1.2), child(pane('notes'), 1)],
              },
              1,
            ),
          ],
        },
        2.2,
      ),
    ],
  };
}

/**
 * 模拟一份旧版本保存的布局：
 * 当时还没有「备注」格，且引用了后来被删除的「legacy-removed」格。
 */
const LEGACY_LAYOUT: SavedNode = {
  kind: 'split',
  dir: 'row',
  children: [
    { size: 1, savedSize: 1, collapsed: false, node: { kind: 'pane', paneId: 'docs' } },
    {
      size: 2,
      savedSize: 2,
      collapsed: false,
      node: {
        kind: 'split',
        dir: 'column',
        children: [
          {
            size: 1.5,
            savedSize: 1.5,
            collapsed: false,
            node: {
              kind: 'split',
              dir: 'row',
              children: [
                { size: 1, savedSize: 1, collapsed: false, node: { kind: 'pane', paneId: 'diagram' } },
                { size: 1, savedSize: 1, collapsed: true, node: { kind: 'pane', paneId: 'legacy-removed' } },
              ],
            },
          },
          { size: 1, savedSize: 1, collapsed: false, node: { kind: 'pane', paneId: 'log' } },
        ],
      },
    },
  ],
};

const SLOT_KEY = (slot: string) => `split-demo.layout.${slot}`;

export default function App() {
  const [tree, setTree] = useState<Node>(() => defaultLayout());
  const [swapSource, setSwapSource] = useState<string | null>(null);
  const [tabActive, setTabActive] = useState<Record<string, number>>({});
  const [message, setMessage] = useState('拖动任意隔板试试；窗口拉窄会自动变成同组切换。');

  const minOf = (paneId: string) => REGISTRY[paneId]?.min ?? { w: 120, h: 80 };

  const handlers: SplitHandlers = {
    dragDivider: (splitId, index, delta, px) =>
      setTree((t) => updateSplit(t, splitId, (s) => applyDividerDrag(s, index, px, delta, minOf))),
    toggleChild: (splitId, index) =>
      setTree((t) => updateSplit(t, splitId, (s) => toggleCollapseInSplit(s, index))),
    togglePane: (paneId) => setTree((t) => togglePaneCollapse(t, paneId)),
    swapPanes: (a, b) => {
      setTree((t) => swapPanes(t, a, b));
      setSwapSource(null);
      setMessage(`已换位：${REGISTRY[a]?.title ?? a} ⇄ ${REGISTRY[b]?.title ?? b}`);
    },
    swapSource,
    setSwapSource,
    tabActive,
    setTabActive: (splitId, index) => setTabActive((m) => ({ ...m, [splitId]: index })),
  };

  const applySaved = (saved: SavedNode, label: string) => {
    const known = new Set(Object.keys(REGISTRY));
    const node = deserialize(saved, known);
    if (!node) {
      setTree(defaultLayout());
      setMessage(`${label}：记录里没有可识别的格子，已回退到默认布局。`);
      return;
    }
    const { root, added } = mergeMissing(node, Object.keys(REGISTRY));
    setTree(root);
    setSwapSource(null);
    setMessage(
      `${label} 已恢复。` +
        (added.length
          ? `记录中缺少的新格子（${added.map((id) => REGISTRY[id].title).join('、')}）已追加到可见位置；`
          : '') +
        '记录里已删除的格子已自动忽略。',
    );
  };

  const save = (slot: 'A' | 'B') => {
    localStorage.setItem(SLOT_KEY(slot), JSON.stringify(serialize(tree)));
    setMessage(`当前布局已保存到方案 ${slot}。`);
  };
  const load = (slot: 'A' | 'B') => {
    const raw = localStorage.getItem(SLOT_KEY(slot));
    if (!raw) {
      setMessage(`方案 ${slot} 还没有内容，先点「存到 ${slot}」。`);
      return;
    }
    try {
      applySaved(JSON.parse(raw) as SavedNode, `方案 ${slot}`);
    } catch {
      setMessage(`方案 ${slot} 的数据损坏，无法恢复。`);
    }
  };

  return (
    <PaneStateProvider>
      <div className="app">
        <header className="toolbar">
          <strong>嵌套分栏例页</strong>
          <button onClick={() => save('A')}>存到 A</button>
          <button onClick={() => load('A')}>恢复 A</button>
          <button onClick={() => save('B')}>存到 B</button>
          <button onClick={() => load('B')}>恢复 B</button>
          <button onClick={() => applySaved(LEGACY_LAYOUT, '旧版布局')}>载入旧版布局（容错演示）</button>
          <button
            onClick={() => {
              setTree(defaultLayout());
              setSwapSource(null);
              setMessage('已重置为默认布局。');
            }}
          >
            重置默认
          </button>
          <span className="message" role="status">{message}</span>
        </header>

        {swapSource && (
          <div className="swap-hint">
            已选中「{REGISTRY[swapSource]?.title}」，再点另一格标题栏上的 ⇄ 完成换位；再点一次取消。
          </div>
        )}

        <main className="workspace">
          <SplitRoot root={tree} registry={REGISTRY} handlers={handlers} />
        </main>

        <details className="checklist">
          <summary>自检清单（对应需求逐条复核）</summary>
          <ol>
            <li>同页同时存在左右（根层、右上、右下）与上下（右列）两种分割，「示意图/参数」是第三层。拖任意隔板或用 Tab 聚焦隔板后按方向键（Shift 大步），各格不会小于最小宽高；拖根层隔板时会被内层「示意图+参数」的最小宽度卡住并停在该位置。</li>
            <li>点格子标题栏的「–」或隔板上的箭头折叠；折叠条上点 »/⌄ 展开后找回折叠前尺寸。先把「示意图」折掉、再把整个右列折掉，然后从外往内依次展开：内层的折叠状态和尺寸关系保持原样。</li>
            <li>把「说明」滚动到中部、在「示意图」里选中某个图形，然后拖动「说明」标题栏到另一格标题栏上（或点两格的 ⇄）：换位后滚动位置和选中项仍在。拖隔板的同时把窗口拉窄再松手，所有格子边界仍然合法。</li>
            <li>反复拉窄/拉宽窗口：装不下时该组变成标签切换（折叠过的格子在标签上标出并可从这里找回），拉回宽屏后恢复之前比例；折叠条和标签都是恢复入口，格子不会永久消失。</li>
            <li>调好布局点「存到 A」，再改乱后点「恢复 A」对比；B 同理。点「载入旧版布局」：记录里没有「备注」、且含已删除的格子 —— 其余格子正常恢复，「备注」被追加到可见位置。</li>
            <li>本页即例页：三层分隔、折叠后换位（先折再 ⇄）、保存与重开都可直接在上面演示。</li>
          </ol>
        </details>
      </div>
    </PaneStateProvider>
  );
}
