// 两个构建产物的源码差异。坏构建：缺图集校验，且路线端点有笔误；
// 修好构建：补上校验与图解配套模块，并把共享格式化模块从 format.js 重命名为 format-core.js。
export const VARIANT_INFO = {
  broken: {
    label: '坏构建',
    note: '缺少图集校验步骤，R-2 路线端点写错，点开图解后渲染报 TypeError。',
    builtAt: '2026-11-28',
  },
  fixed: {
    label: '修好构建',
    note: '补上图集校验（先校验再渲染），修正路线端点，新增图解图例与处置建议模块。',
    builtAt: '2026-12-02',
  },
};

function removeBlock(source, begin, end) {
  const start = source.indexOf(begin);
  const stop = source.indexOf(end, start);
  if (start < 0 || stop < 0) throw new Error(`scenario block not found: ${begin}`);
  return source.slice(0, start) + source.slice(stop + end.length);
}

function replaceOnce(source, from, to, label) {
  if (!source.includes(from)) throw new Error(`scenario pattern not found: ${label}`);
  return source.replace(from, to);
}

// 把 fixed 源码改造成 broken 源码（所有替换都针对源码文本，不做构建期开关）
export function toBroken(files) {
  const next = { ...files };

  next['src/assets/guides/atlas-loader.js'] = removeBlock(
    next['src/assets/guides/atlas-loader.js'],
    '  // ledger-scenario:verify-begin',
    '  // ledger-scenario:verify-end\n',
  );

  next['src/assets/guides/atlas-table.js'] = replaceOnce(
    next['src/assets/guides/atlas-table.js'],
    "to: 'K14+240', color: '#1baf7a'",
    "to: 'K14:240', color: '#1baf7a'",
    'route endpoint typo',
  );

  next['src/assets/guides/station-graph.js'] = replaceOnce(
    next['src/assets/guides/station-graph.js'],
    "    if (!start || !end) return '';  // ledger-scenario:station-guard\n",
    '',
    'broken station graph drops endpoint guard',
  );
  next['src/pages/guides.js'] = removeBlock(
    next['src/pages/guides.js'],
    '    // ledger-scenario:rows-begin\n',
    '    // ledger-scenario:legend-end\n',
  );
  next['src/pages/guides.js'] = removeBlock(
    next['src/pages/guides.js'],
    '        // ledger-scenario:legend-slot-begin\n',
    '        // ledger-scenario:legend-slot-end\n',
  );
  next['src/pages/guides.js'] = replaceOnce(
    next['src/pages/guides.js'],
    `      el('div', { class: 'card panel-inner' },
        el('h2', { text: '桥梁级处置建议' }),
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', { text: '桥梁' }), el('th', { text: '部位' }), el('th', { text: '等级' }), el('th', { text: '处置' }))),
          el('tbody', {}, ...inspectionRows.map((r) => el('tr', {},
            el('td', { class: 'mono', text: r.station }), el('td', { text: r.part }),
            el('td', {}, el('span', { class: \`badge \${r.level === '四级' ? 'muted' : r.level === '三级' ? 'danger' : 'warn'}\`, text: r.level })),
            el('td', { text: r.action }),
          ))),
        ),
        el('p', { class: 'hint', text: inspectionFooter }),
      ),
`,
    '',
    'broken guides drops inspection rows card',
  );
  next['src/pages/guides.js'] = replaceOnce(
    next['src/pages/guides.js'],
    `            el('p', { class: 'hint', text: '桥梁级处置建议随图集一起加载，点开上方按钮后显示。' }),
            el('div', { id: 'inspection-rows' }),`,
    `            el('p', { class: 'hint', text: '处置建议表暂未随图集提供。' }),`,
    'broken guides drops rows placeholder',
  );

  return next;
}

// 修好构建：把共享格式化模块改名，用于比较两次产物时识别“文件名变了、内容没变”
export function renameSharedFormat(files) {
  const next = { ...files };
  const target = 'src/shared/format.js';
  const renamed = 'src/shared/format-core.js';
  next[renamed] = next[target];
  delete next[target];
  for (const [path, code] of Object.entries(next)) {
    if (path === renamed) continue;
    if (!code.includes("shared/format.js")) continue;
    next[path] = code.replaceAll("shared/format.js", "shared/format-core.js");
  }
  return next;
}
