import type { MedCapturedError } from '../types';
import { getCapturedErrors, clearCapturedErrors } from '../observability/error-capture';
import { copyText, downloadJson, h, toast } from './dom';

/** 故障演练面板：展示浏览器真实捕获的压缩堆栈，支持复制 / 导出 */

function renderStackBlock(entry: MedCapturedError): HTMLElement {
  const pre = h('pre', { class: 'stack-block' }, [entry.stack]);
  const copyBtn = h(
    'button',
    {
      class: 'btn btn-ghost btn-sm',
      onclick: async () => {
        const ok = await copyText(entry.stack);
        toast(ok ? '压缩堆栈已复制（可交给离线还原工具）' : '复制失败，请手动选择文本', ok ? 'success' : 'error');
      },
    },
    ['复制堆栈'],
  );

  const header = h('div', { class: 'stack-entry-header' }, [
    h('span', { class: `kind-badge kind-${entry.kind}` }, [
      entry.kind === 'sync' ? '同步异常' : entry.kind === 'promise' ? '异步拒绝' : '资源错误',
    ]),
    h('strong', { class: 'stack-message' }, [entry.message]),
    h('span', { class: 'stack-time' }, [entry.at.replace('T', ' ').slice(0, 19)]),
    copyBtn,
  ]);

  return h('div', { class: 'stack-entry', datasetErrorId: entry.id }, [header, pre]);
}

export function createErrorPanel(): HTMLElement {
  const listHost = h('div', { class: 'stack-list' });

  const refresh = (): void => {
    const entries = getCapturedErrors();
    listHost.replaceChildren();
    if (entries.length === 0) {
      listHost.appendChild(
        h('div', { class: 'empty-hint' }, [
          '尚无捕获记录。点击上方任一「可控触发」按钮，浏览器会在此保存压缩后的原始报错堆栈。',
        ]),
      );
      return;
    }
    for (const entry of entries) listHost.appendChild(renderStackBlock(entry));
  };

  const exportBtn = h(
    'button',
    {
      class: 'btn btn-ghost btn-sm',
      onclick: () => {
        const entries = getCapturedErrors();
        if (entries.length === 0) {
          toast('暂无可导出的堆栈', 'error');
          return;
        }
        downloadJson(`captured-stacks-${Date.now()}.json`, {
          exportedAt: new Date().toISOString(),
          scenarioId: entries[0]?.scenarioId,
          errors: entries,
        });
        toast('已导出 captured-stacks JSON', 'success');
      },
    },
    ['导出 JSON'],
  );

  const clearBtn = h(
    'button',
    {
      class: 'btn btn-ghost btn-sm',
      onclick: () => {
        clearCapturedErrors();
        refresh();
        toast('捕获记录已清空');
      },
    },
    ['清空'],
  );

  const panel = h('section', { class: 'panel error-panel', id: 'fault-drill-panel' }, [
    h('div', { class: 'panel-head' }, [
      h('div', {}, [
        h('h2', {}, ['可控报错触发与堆栈捕获']),
        h('p', { class: 'panel-sub' }, [
          '三个触发点分别位于诊断引擎、文档渲染器与异步报告加载器，抛出位置均带 @audit-expect 标记。',
        ]),
      ]),
      h('div', { class: 'panel-actions' }, [exportBtn, clearBtn]),
    ]),
    h('div', { class: 'trigger-grid' }, [
      h(
        'button',
        { class: 'btn btn-danger trigger-btn', dataTrigger: 'diagnose', onclick: () => dispatchTrigger('diagnose') },
        [h('span', { class: 'trigger-code' }, ['E-DIAG-001']), h('span', {}, ['触发诊断引擎同步异常'])],
      ),
      h(
        'button',
        { class: 'btn btn-danger trigger-btn', dataTrigger: 'render', onclick: () => dispatchTrigger('render') },
        [h('span', { class: 'trigger-code' }, ['MED-RENDER-002']), h('span', {}, ['触发文档渲染层异常'])],
      ),
      h(
        'button',
        { class: 'btn btn-danger trigger-btn', dataTrigger: 'async', onclick: () => dispatchTrigger('async') },
        [h('span', { class: 'trigger-code' }, ['E-ASYNC-002']), h('span', {}, ['触发异步报告拒绝'])],
      ),
    ]),
    listHost,
    h('p', { class: 'panel-footnote' }, [
      '提示：合规版（场景 06）浏览器侧不携带 source map，这里显示的是与真实用户上报一致的压缩堆栈；',
      '使用仓库内 `npm run restore -- --stack <堆栈文件>` 配合离线保管的 internal-maps 即可还原到原始 TS 行列。',
    ]),
  ]);

  window.addEventListener('med:error-captured', () => refresh());
  refresh();
  return panel;
}

async function dispatchTrigger(kind: 'diagnose' | 'render' | 'async'): Promise<void> {
  const api = window.__medAftersales;
  if (!api) {
    toast('应用尚未初始化', 'error');
    return;
  }
  try {
    await api.trigger(kind);
  } catch (err) {
    // trigger 内部已统一记录，这里仅兜底
    console.error('[fault-drill] trigger failed', err);
  }
}
