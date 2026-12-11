import type { ReviewStore } from '../core/store';
import { parseToUm } from '../core/units';
import { h, toast } from './dom';

// 本模块仅在「批量导入」tab 打开时加载，不计入冷开单条复核资源。
// CSV 形如：pointId,reading,note
// reading 为空表示缺测；单位按测点自身定义解析（mm / in）。
export function createImportView(store: ReviewStore): HTMLElement {
  const textarea = h('textarea', {
    style: 'width:100%;height:220px;font-family:ui-monospace,monospace;font-size:12px',
    placeholder: 'P00000,0.12,复测正常\nP00001,,设备未到位\nP00002,0.0048,角缝复核'
  }) as HTMLTextAreaElement;

  const fileInput = h('input', { type: 'file', accept: '.csv,.txt' }) as HTMLInputElement;
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    textarea.value = await file.text();
  });

  const resultLine = h('div', { class: 'hint', style: 'margin-top:8px' }, '尚未导入');

  function doImport(): void {
    const lines = textarea.value.split(/\r?\n/).filter((l) => l.trim() !== '');
    let ok = 0;
    let missing = 0;
    const errors: string[] = [];
    for (const [i, line] of lines.entries()) {
      const parts = line.split(',').map((p) => p.trim());
      const pointId = parts[0];
      if (!pointId) {
        errors.push(`第 ${i + 1} 行缺少测点号`);
        continue;
      }
      let def;
      try {
        def = store.getDef(pointId);
      } catch {
        errors.push(`第 ${i + 1} 行未知测点 ${pointId}`);
        continue;
      }
      try {
        const um = parseToUm(parts[1] ?? '', def.unit);
        store.updateReading(pointId, um);
        if (um === null) missing++;
        else ok++;
        if (parts[2]) store.saveNote(pointId, parts[2]);
      } catch (err) {
        errors.push(`第 ${i + 1} 行：${(err as Error).message}`);
      }
    }
    resultLine.textContent = `导入完成：有效读数 ${ok} 条，缺测 ${missing} 条，错误 ${errors.length} 行`;
    if (errors.length) toast(errors.slice(0, 3).join('；') + (errors.length > 3 ? ' …' : ''));
    else toast('整批读数已导入并逐条按现行公差判定');
  }

  const sampleBtn = h('button', {}, '填入示例 CSV');
  sampleBtn.addEventListener('click', () => {
    textarea.value = store.job.points
      .slice(0, 8)
      .map((d, i) =>
        i % 3 === 1 ? `${d.pointId},,设备未到位` : `${d.pointId},${d.unit === 'in' ? '0.02' : '0.10'},手写说明${i}`
      )
      .join('\n');
  });

  return h(
    'div',
    { class: 'panel' },
    h('h2', { style: 'margin:0 0 8px;font-size:15px' }, '整批读数导入'),
    h('p', { class: 'hint' }, '每行「测点号,读数,手写说明」；读数留空记缺测；mm 与 inch 按测点单位自动换算为整数微米后再判定。'),
    h('div', { class: 'row-actions', style: 'margin-bottom:8px' }, fileInput, sampleBtn),
    textarea,
    h('div', { class: 'row-actions', style: 'margin-top:8px' }, h('button', { class: 'primary', onClick: () => doImport() }, '导入并逐条判定'), resultLine)
  );
}
