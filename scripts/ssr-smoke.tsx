/* SSR 冒烟: 验证 App 及各主要面板在首次渲染时不抛运行时错误, 且关键内容都在 */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import App from '../src/App';
import { AuditPanel } from '../src/components/AuditPanel';
import { Inspector } from '../src/components/Inspector';
import { PreviewPane } from '../src/components/PreviewPane';
import { createSampleState } from '../src/data/sample';

const noop = () => {};

const appHtml = renderToString(createElement(App));

const state = createSampleState();
const auditHtml = renderToString(
  createElement(AuditPanel, {
    state,
    lastChange: null,
    onLocate: noop,
    onResetOrder: noop,
    onScenarioAdd: noop,
    onScenarioRemoveLock: noop,
  }),
);

const inspectorWideHtml = renderToString(
  createElement(Inspector, {
    state,
    selectedGroupId: 'g-cover',
    editProfile: 'wide',
    onEditProfileChange: noop,
    actions: {
      onRename: noop,
      onAddPhoto: noop,
      onRemovePhoto: noop,
      onWidePatch: noop,
      onNarrowPatch: noop,
      onSetCover: noop,
      onRelock: noop,
      onUnlock: noop,
      onMoveAdjacent: noop,
      onSelectGroup: noop,
    },
  }),
);

const inspectorNarrowHtml = renderToString(
  createElement(Inspector, {
    state,
    selectedGroupId: 'g-street',
    editProfile: 'narrow',
    onEditProfileChange: noop,
    actions: {
      onRename: noop,
      onAddPhoto: noop,
      onRemovePhoto: noop,
      onWidePatch: noop,
      onNarrowPatch: noop,
      onSetCover: noop,
      onRelock: noop,
      onUnlock: noop,
      onMoveAdjacent: noop,
      onSelectGroup: noop,
    },
  }),
);

const paneWideHtml = renderToString(
  createElement(PreviewPane, {
    profileId: 'wide',
    state,
    selectedId: 'g-mist',
    selectionSource: 'wide',
    locate: null,
    wideFrameWidth: 1080,
    onFrameWidthChange: noop,
    onSelect: noop,
    onCommitDrop: noop,
    onMoveAdjacent: noop,
    onSpanStep: noop,
    onDragStartBlocked: noop,
  }),
);

const paneNarrowHtml = renderToString(
  createElement(PreviewPane, {
    profileId: 'narrow',
    state,
    selectedId: null,
    selectionSource: null,
    locate: null,
    wideFrameWidth: 1080,
    onFrameWidthChange: noop,
    onSelect: noop,
    onCommitDrop: noop,
    onMoveAdjacent: noop,
    onSpanStep: noop,
    onDragStartBlocked: noop,
  }),
);

const all = [appHtml, auditHtml, inspectorWideHtml, inspectorNarrowHtml, paneWideHtml, paneNarrowHtml].join('\n');

const mustContain = [
  '影展版面编排台',
  '雾光 · 在线摄影展',
  '山影序章',
  '雾中君山',
  '湖畔四季',
  '街角光影',
  '夜航',
  '锁定封面',
  '宽屏版面',
  '窄屏版面',
  '差异与继承',
  '导出布局数据',
  '导入布局',
  '给《雾中君山》加一张图',
  '撤掉《山影序章》锁定封面',
  '继承矩阵',
  '顺序差异',
  '封面占列',
  '小图占列',
  '设为封面',
  '加一张同标题图',
  '顺序纵排',
  '三列小图',
  '焦点锚定',
  'Alt',
  '12 栅格',
];

let failed = 0;
for (const text of mustContain) {
  if (!all.includes(text)) {
    console.error(`  ✗ SSR HTML 缺少: ${text}`);
    failed += 1;
  }
}

// 未使用的占位引用已移除

if (failed > 0) {
  console.error(`SSR 冒烟失败: ${failed} 项缺失`);
  process.exit(1);
}
console.log(`SSR 冒烟通过: ${mustContain.length} 个关键内容全部渲染 (App ${appHtml.length}, 审计 ${auditHtml.length}, 属性×2, 预览×2)`);
