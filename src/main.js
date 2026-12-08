import { loadEntry, loadSecondary } from 'virtual:buoy-loader';
import { RANGES, STATIONS, AUDITED_FIELDS } from './app/domain.js';
import { getReviewRecords, getImportCsv } from './app/samples.js';

const root = () => document.getElementById('root');

// BUOY: boot
// 启动路径只做最小工作：挂载一级页（录入）。
// 二级页（导入/复核）通过 loadSecondary 获取；它是否已进入首屏，由版本装配方式（ref/split）决定。
export async function boot() {
  await showEntry();
  return { loadSecondary };
}

// BUOY: boot-entry
async function showEntry() {
  const entry = await loadEntry();
  entry.mount(root(), { openSecondary: () => openSecondary({ pane: 'import' }) });
}

// BUOY: boot-secondary-route
// 第二入口：可以来自一级页按钮，也可以由 URL 直接进入（?goto=secondary）。
async function openSecondary(options = {}) {
  const secondary = await loadSecondary();
  const sample = options.sample ?? 'review';
  secondary.mount(root(), {
    pane: options.pane ?? 'import',
    sample,
    records: getReviewRecords(),
    csv: sample === 'import' ? getImportCsv() : null,
    onBack: () => showEntry(),
  });
  return secondary;
}

// BUOY: boot-rules
// 启动时把业务常量挂到 window，供测试脚本与报告读取（避免测试脚本硬编码量程）。
export function exposeRules() {
  window.__rules = { RANGES, STATIONS, AUDITED_FIELDS };
}

boot().then(async (api) => {
  exposeRules();
  const params = new URLSearchParams(location.search);
  if (params.get('goto') === 'secondary') {
    const secondary = await openSecondary({
      pane: params.get('pane') ?? 'import',
      sample: params.get('sample') ?? 'review',
    });
    window.__buoy = { ...api, secondary };
  } else {
    window.__buoy = api;
  }
});
