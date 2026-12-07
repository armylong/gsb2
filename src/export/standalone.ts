import type { DataCell, HeaderCell, TableDef } from '../domain/types'
import { buildLayout, type Placement } from '../domain/layout'
import { analyzeCell, relationSnapshot } from '../domain/relations'
import { describeHeader, findCell, headersOf } from '../domain/tableUtils'

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function jsonForScript(value: unknown): string {
  const json = JSON.stringify(value)
  // 避免导出的 JSON 提前闭合 script，或包含 JS 不能直接内嵌的行分隔符
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(new RegExp(String.fromCharCode(0x2028), 'g'), '\\u2028')
    .replace(new RegExp(String.fromCharCode(0x2029), 'g'), '\\u2029')
}

interface ExportHeader {
  id: string
  text: string
  axis: 'row' | 'col'
  level: number
  start: number
  span: number
  location: string
}

interface ExportCell {
  id: string
  row: number
  col: number
  rowSpan: number
  colSpan: number
  value: string
  kind: string
  reading: string
  rowHeaders: ExportHeader[]
  colHeaders: ExportHeader[]
  explicit: boolean
  issues: { code: string; message: string }[]
  inferredAmbiguous: boolean
  fallbackToInferred: boolean
  broken: boolean
}

interface ExportPayload {
  title: string
  note: string
  rowLevels: string[]
  colLevels: string[]
  cells: ExportCell[]
  headers: ExportHeader[]
  rowCount: number
  colCount: number
}

function exportHeader(header: HeaderCell): ExportHeader {
  return {
    id: header.id,
    text: header.text,
    axis: header.axis,
    level: header.level,
    start: header.start,
    span: header.span,
    location: `${header.axis === 'row' ? '行' : '列'}表头 · 第 ${header.level + 1} 层 · 第 ${
      header.start + 1
    }–${header.start + header.span} ${header.axis === 'row' ? '行' : '列'}`,
  }
}

export function buildExportData(table: TableDef): ExportPayload {
  const cells: ExportCell[] = table.cells.map((cell) => {
    const a = analyzeCell(table, cell.id)
    return {
      id: cell.id,
      row: cell.row,
      col: cell.col,
      rowSpan: cell.rowSpan,
      colSpan: cell.colSpan,
      value: cell.value,
      kind: cell.kind,
      reading: a.reading,
      rowHeaders: a.effectiveRow.map(exportHeader),
      colHeaders: a.effectiveCol.map(exportHeader),
      explicit: a.hasExplicit,
      issues: a.issues.map((i) => ({ code: i.code, message: i.message })),
      inferredAmbiguous: a.inferredAmbiguous && !a.hasExplicitRow,
      fallbackToInferred: a.issues.length > 0 && !a.hasExplicitRow && !a.hasExplicitCol,
      broken: a.broken,
    }
  })
  return {
    title: table.title,
    note: table.note,
    rowLevels: table.rowLevelLabels,
    colLevels: table.colLevelLabels,
    cells,
    headers: [...table.rowHeaders, ...table.colHeaders].map(exportHeader),
    rowCount: table.rows.length,
    colCount: table.cols.length,
  }
}

function cellClass(cell: DataCell, broken: boolean): string {
  const classes = ['cell', 'focusable']
  if (cell.kind === 'note') classes.push('note')
  if (broken) classes.push('broken')
  return classes.join(' ')
}

function buildTableMarkup(table: TableDef, data: ExportPayload): string {
  const layout = buildLayout(table)
  const byId = new Map(data.cells.map((c) => [c.id, c]))

  const buckets = new Map<number, Placement[]>()
  for (const p of layout.placements) {
    const list = buckets.get(p.row) ?? []
    list.push(p)
    buckets.set(p.row, list)
  }
  const at = (r: number) => (buckets.get(r) ?? []).slice().sort((a, b) => a.col - b.col)

  const lines: string[] = []
  lines.push('<table class="grid" id="grid-table">')
  lines.push('<caption>' + esc(table.title) + '</caption>')
  lines.push('<thead>')
  for (let r = 0; r < layout.headerRows; r += 1) {
    lines.push('<tr class="header-row">')
    for (const p of at(r)) {
      if (p.kind === 'corner') {
        lines.push(
          `<th class="corner" rowspan="${p.rowSpan}" colspan="${p.colSpan}">${esc(p.text ?? '')}</th>`,
        )
      } else if (p.kind === 'colHeader' && p.header) {
        lines.push(
          `<th class="ch" scope="col" data-header-id="${esc(p.header.id)}" rowspan="${p.rowSpan}" colspan="${p.colSpan}" title="${esc(
            exportHeader(p.header).location,
          )}">${esc(p.header.text)}</th>`,
        )
      }
    }
    lines.push('</tr>')
  }
  lines.push('</thead>')
  lines.push('<tbody>')
  for (let r = layout.headerRows; r < layout.totalRows; r += 1) {
    lines.push('<tr class="body-row">')
    for (const p of at(r)) {
      if (p.kind === 'rowHeader' && p.header) {
        lines.push(
          `<th class="rh" scope="row" data-header-id="${esc(p.header.id)}" rowspan="${p.rowSpan}" colspan="${p.colSpan}" title="${esc(
            exportHeader(p.header).location,
          )}">${esc(p.header.text)}</th>`,
        )
      } else if (p.kind === 'data' && p.cell) {
        const info = byId.get(p.cell.id)
        lines.push(
          `<td class="${cellClass(p.cell, info?.broken ?? false)}" tabindex="0" data-cell-id="${esc(
            p.cell.id,
          )}" rowspan="${p.rowSpan}" colspan="${p.colSpan}"><span class="val">${esc(p.cell.value)}</span></td>`,
        )
      }
    }
    lines.push('</tr>')
  }
  lines.push('</tbody>')
  lines.push('</table>')
  return lines.join('\n')
}

export function buildStandaloneHtml(table: TableDef): string {
  const data = buildExportData(table)
  const brokenCells = data.cells.filter((c) => c.broken)
  const brokenList = brokenCells.length
    ? `<ul class="broken-list">${brokenCells
        .map(
          (c) =>
            `<li><button class="link" data-goto="${esc(c.id)}">第 ${c.row + 1} 行第 ${c.col + 1} 列：${esc(
              c.reading,
            )}</button> <span class="issue">${esc(
              c.issues.length ? c.issues.map((i) => i.message).join('；') : '推断出的标题有歧义',
            )}</span></li>`,
        )
        .join('')}</ul>`
    : '<p class="ok">所有数据格的标题关联均可解析。</p>'

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(table.title)} · 标题关系导出版</title>
<style>
:root { color-scheme: light; }
body { margin: 0; font-family: "Helvetica Neue", "PingFang SC", "Microsoft YaHei", sans-serif; background: #f4f5f7; color: #1f2933; }
.page { max-width: 1180px; margin: 0 auto; padding: 24px 20px 60px; }
h1 { font-size: 21px; margin: 0 0 6px; }
.note { color: #52606d; font-size: 13px; line-height: 1.6; margin: 0 0 18px; }
.layout { display: flex; gap: 20px; align-items: flex-start; flex-wrap: wrap; }
.table-wrap { flex: 1 1 640px; overflow: auto; background: #fff; border: 1px solid #d9e2ec; border-radius: 8px; padding: 12px; }
table.grid { border-collapse: collapse; width: 100%; font-size: 13px; }
table.grid caption { text-align: left; font-weight: 600; font-size: 14px; padding: 4px 6px 10px; }
th, td { border: 1px solid #cbd2d9; padding: 6px 8px; text-align: center; vertical-align: middle; }
th.corner { background: #e4e7eb; color: #3e4c59; font-weight: 500; font-size: 12px; }
th.rh { background: #dbeafe; }
th.ch { background: #fdebd0; font-weight: 600; }
td.cell { cursor: pointer; background: #fff; }
td.note { background: #fff8e1; font-style: italic; color: #7c5e00; }
td.cell:focus, td.cell.selected { outline: 2px solid #2563eb; outline-offset: -2px; }
td.cell.broken { background: #fee2e2; }
td.cell.broken::after { content: " ⚠"; color: #b91c1c; }
.panel { flex: 0 0 360px; position: sticky; top: 16px; background: #fff; border: 1px solid #d9e2ec; border-radius: 8px; padding: 14px 16px; font-size: 13px; line-height: 1.55; }
.panel h2 { font-size: 13px; margin: 14px 0 6px; color: #52606d; letter-spacing: .04em; }
.reading { font-size: 15px; font-weight: 600; background: #eff6ff; border-left: 3px solid #2563eb; padding: 8px 10px; border-radius: 4px; }
.sources { display: flex; flex-wrap: wrap; gap: 4px 8px; padding: 0; margin: 0; list-style: none; }
.sources li { border: 1px solid #d9e2ec; border-radius: 4px; padding: 3px 7px; font-size: 12px; background: #f8fafc; }
.muted { color: #7b8794; }
.warn { color: #b91c1c; background: #fef2f2; border: 1px solid #fecaca; border-radius: 4px; padding: 6px 8px; margin-top: 6px; }
.badge { display: inline-block; font-size: 11px; padding: 1px 6px; border-radius: 3px; margin-left: 4px; }
.badge.explicit { background: #e0e7ff; color: #3730a3; }
.badge.inferred { background: #ecfdf5; color: #065f46; }
.broken-panel { margin: 22px 0 0; background: #fff; border: 1px solid #fecaca; border-radius: 8px; padding: 12px 16px; font-size: 13px; }
.broken-list { margin: 6px 0 0; padding-left: 18px; }
.link { border: none; background: none; color: #1d4ed8; cursor: pointer; padding: 0; font: inherit; text-decoration: underline; }
.ok { color: #065f46; }
.hint { color: #7b8794; font-size: 12px; margin-top: 10px; }
</style>
</head>
<body>
<div class="page">
  <h1>${esc(table.title)}</h1>
  <p class="note">${esc(table.note)}</p>
  <div class="layout">
    <div class="table-wrap">
${buildTableMarkup(table, data)}
      <p class="hint">点击数据格查看完整读法；键盘用方向键逐格移动，Tab 在格与格之间跳转。浅红色格为无法解析的关联。</p>
    </div>
    <aside class="panel" id="panel">
      <div class="muted" id="panel-empty">请选择一个数据格。</div>
      <div id="panel-body" hidden>
        <div class="reading" id="panel-reading"></div>
        <h2>标题来源</h2>
        <ul class="sources" id="panel-sources"></ul>
        <div id="panel-issues"></div>
      </div>
    </aside>
  </div>
  <section class="broken-panel">
    <strong>无法解析的关联（${brokenCells.length}）</strong>
    ${brokenList}
  </section>
</div>
<script id="payload" type="application/json">${jsonForScript(data)}</script>
<script>
(function () {
  var data = JSON.parse(document.getElementById('payload').textContent);
  var cells = {};
  data.cells.forEach(function (c) { cells[c.id] = c; });
  var table = document.getElementById('grid-table');
  var panelEmpty = document.getElementById('panel-empty');
  var panelBody = document.getElementById('panel-body');
  var readingEl = document.getElementById('panel-reading');
  var sourcesEl = document.getElementById('panel-sources');
  var issuesEl = document.getElementById('panel-issues');
  var current = null;

  function esc(text) {
    var d = document.createElement('div');
    d.textContent = text;
    return d.innerHTML;
  }

  function select(id, focus) {
    var el = table.querySelector('[data-cell-id="' + id + '"]');
    if (!el) return;
    if (current) current.classList.remove('selected');
    current = el;
    el.classList.add('selected');
    if (focus) el.focus();
    render(cells[id]);
  }

  function render(cell) {
    if (!cell) return;
    panelEmpty.hidden = true;
    panelBody.hidden = false;
    readingEl.innerHTML = esc(cell.reading) +
      '<span class="badge ' + (cell.explicit ? 'explicit' : 'inferred') + '">' +
      (cell.explicit ? '含显式关联' : '全部推断') + '</span>';
    var html = '';
    cell.rowHeaders.forEach(function (h) {
      html += '<li><strong>' + esc(h.text) + '</strong><br><span class="muted">' + esc(h.location) + '</span></li>';
    });
    cell.colHeaders.forEach(function (h) {
      html += '<li><strong>' + esc(h.text) + '</strong><br><span class="muted">' + esc(h.location) + '</span></li>';
    });
    sourcesEl.innerHTML = html || '<li class="muted">没有可用的标题</li>';
    var issueHtml = '';
    cell.issues.forEach(function (i) { issueHtml += '<div class="warn">' + esc(i.message) + '</div>'; });
    if (cell.inferredAmbiguous) issueHtml += '<div class="warn">推断出的标题在本格产生歧义，请指定显式关联。</div>';
    if (cell.fallbackToInferred) issueHtml += '<div class="warn">显式引用不可用，本格已回退到位置推断。</div>';
    issuesEl.innerHTML = issueHtml;
  }

  table.addEventListener('click', function (event) {
    var el = event.target.closest('[data-cell-id]');
    if (!el) return;
    select(el.getAttribute('data-cell-id'), false);
  });

  table.addEventListener('keydown', function (event) {
    var el = event.target.closest('[data-cell-id]');
    if (!el) return;
    var key = event.key;
    var offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (key in offsets) {
      event.preventDefault();
      var info = cells[el.getAttribute('data-cell-id')];
      var dr = offsets[key][0], dc = offsets[key][1];
      var target = neighbor(info, dr, dc);
      if (target) select(target.id, true);
    }
  });

  /** 从当前格朝某方向找最近邻格，跨过被合并格覆盖的位置 */
  function neighbor(info, dr, dc) {
    var exact = data.cells.find(function (c) {
      return c.row === Math.min(data.rowCount - 1, Math.max(0, info.row + dr)) &&
             c.col === Math.min(data.colCount - 1, Math.max(0, info.col + dc));
    });
    if (exact) return exact;
    if (dr !== 0) {
      var nextRow = dr > 0 ? info.row + info.rowSpan : info.row - 1;
      return data.cells.find(function (c) {
        return c.row <= nextRow && c.row + c.rowSpan > nextRow &&
               c.col <= info.col && c.col + c.colSpan > info.col;
      });
    }
    var nextCol = dc > 0 ? info.col + info.colSpan : info.col - 1;
    if (nextCol < 0 || nextCol >= data.colCount) return undefined;
    return data.cells.find(function (c) {
      return c.col <= nextCol && c.col + c.colSpan > nextCol &&
             c.row <= info.row && c.row + c.rowSpan > info.row;
    });
  }

  document.querySelectorAll('[data-goto]').forEach(function (btn) {
    btn.addEventListener('click', function () { select(btn.getAttribute('data-goto'), true); });
  });
})();
</script>
</body>
</html>`
}

export function downloadHtml(filename: string, html: string): void {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.html') ? filename : `${filename}.html`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 供测试使用：导出数据里每个格子的读法 */
export function exportedReadings(table: TableDef): Record<string, string> {
  return Object.fromEntries(buildExportData(table).cells.map((c) => [c.id, c.reading]))
}

/** 供测试使用：核对导出 HTML 中是否包含表格与关系数据 */
export function exportHeaderCount(table: TableDef): number {
  return headersOf(table, 'row').length + headersOf(table, 'col').length
}

export {
  findCell,
  relationSnapshot,
  describeHeader,
  esc as escapeHtml,
  jsonForScript,
}
