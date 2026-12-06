import { CHARACTERS, getCharacter } from '../data/characters';
import { evaluateCharacter } from './checker';
import { formatTime } from './storage';
import type { AttemptVerdict, CharacterDef, SessionMap } from '../types';

const OUTCOME_LABEL: Record<string, string> = {
  correct: '顺序正确',
  swap: '允许互换',
  early: '顺序不符',
  'closing-early': '收尾过早',
  duplicate: '重复描画',
  pending: '待判断',
};

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 生成一张带编号笔道的田字格 SVG 字符串（用于导出的练习稿） */
export function gridSvgString(char: CharacterDef): string {
  const paths = char.strokes
    .map((st) => {
      const d = st.nodes.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
      // 末段箭头（指示运笔方向）
      const n = st.nodes;
      const prev = n[n.length - 2];
      const end = n[n.length - 1];
      const ang = Math.atan2(end.y - prev.y, end.x - prev.x);
      const size = 3.4;
      const a1 = ang + Math.PI - 0.42;
      const a2 = ang - Math.PI + 0.42;
      const p1 = { x: end.x + Math.cos(a1) * size, y: end.y + Math.sin(a1) * size };
      const p2 = { x: end.x + Math.cos(a2) * size, y: end.y + Math.sin(a2) * size };
      const arrow = `<path d="M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)} L ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}" fill="none" stroke="#9a8d76" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>`;
      const badgePos = st.labelAt ?? st.nodes[0];
      const badge = `
        <g>
          <circle cx="${badgePos.x}" cy="${badgePos.y}" r="4.2" fill="#fffdf7" stroke="#b03a2e" stroke-width="0.9"/>
          <text x="${badgePos.x}" y="${badgePos.y + 1.7}" text-anchor="middle" font-size="5" font-weight="700" fill="#b03a2e" font-family="PingFang SC, Microsoft YaHei, sans-serif">${st.index}</text>
        </g>`;
      return `
        <path d="${d}" fill="none" stroke="#c3b69e" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>
        ${arrow}
        ${badge}`;
    })
    .join('');

  return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(char.char)}笔顺练习格" style="width:100%;height:auto;display:block">
    <rect x="8" y="8" width="84" height="84" fill="#fffdf7" stroke="#2b2620" stroke-width="1.1"/>
    <line x1="50" y1="8" x2="50" y2="92" stroke="#c9bfa9" stroke-width="0.7" stroke-dasharray="2.6 2.4"/>
    <line x1="8" y1="50" x2="92" y2="50" stroke="#c9bfa9" stroke-width="0.7" stroke-dasharray="2.6 2.4"/>
    ${paths}
  </svg>`;
}

export interface SessionSummary {
  charId: string;
  char: string;
  count: number;
  sampleTitles: string[];
}

export function summarizeSessions(sessions: SessionMap): SessionSummary[] {
  return CHARACTERS.filter((c) => (sessions[c.id]?.length ?? 0) > 0).map((c) => ({
    charId: c.id,
    char: c.char,
    count: sessions[c.id].length,
    sampleTitles: [...new Set(sessions[c.id].map((a) => a.sampleLabel).filter(Boolean))] as string[],
  }));
}

function geoCell(char: CharacterDef, v: AttemptVerdict): string {
  const g = v.geo;
  if (g.wasPending && g.resolvedBy !== undefined && g.strokeId) {
    return `模糊→第${g.resolvedBy + 1}笔区分`;
  }
  if (g.status === 'ambiguous') return '模糊待判';
  if (!g.strokeId) return '未贴合';
  const st = char.strokes.find((s) => s.id === g.strokeId);
  const dir = g.reversed ? '反向' : g.orientation === 'reverse' ? '反向' : '顺向';
  const jump = g.jumpLike && g.landedOther ? '·串笔' : g.landedOther ? '·越位' : '';
  return `第${st?.index ?? '?'}笔 ${st?.name ?? ''} ${dir}${jump}`;
}

interface DetailRow {
  char: CharacterDef;
  attemptIndex: number;
  createdAt: number;
  source: string;
  profileLabel: string;
  v: AttemptVerdict;
}

function buildRows(sessions: SessionMap): DetailRow[] {
  const rows: DetailRow[] = [];
  for (const char of CHARACTERS) {
    const attempts = sessions[char.id] ?? [];
    if (attempts.length === 0) continue;
    const evalA = evaluateCharacter(char, attempts, char.profiles[0]);
    const evalB = evaluateCharacter(char, attempts, char.profiles[1]);
    attempts.forEach((a, i) => {
      const source = a.source === 'sample' ? `示例：${a.sampleLabel ?? a.sampleId ?? ''}` : '手动比划';
      rows.push({ char, attemptIndex: i, createdAt: a.createdAt, source, profileLabel: '解释甲·规范', v: evalA.verdicts[i] });
      rows.push({ char, attemptIndex: i, createdAt: a.createdAt, source, profileLabel: '解释乙·灵活', v: evalB.verdicts[i] });
    });
  }
  return rows;
}

/** 导出 CSV（带 BOM，Excel 直接打开不乱码） */
export function buildDetailsCsv(sessions: SessionMap): string {
  const header = [
    '字', '拼音', '序号', '时间', '来源', '规则解释',
    '识别笔道', '方向', '识别情况', '顺序判定', '缺失先行笔', '判定说明',
  ];
  const lines = [header.join(',')];
  for (const r of buildRows(sessions)) {
    const v = r.v;
    const st = v.geo.strokeId ? r.char.strokes.find((s) => s.id === v.geo.strokeId) : null;
    const cells = [
      r.char.char,
      r.char.pinyin,
      String(r.attemptIndex + 1),
      formatTime(r.createdAt),
      r.source,
      r.profileLabel,
      st ? `第${st.index}笔 ${st.name}` : '—',
      v.geo.reversed ? '反向' : v.geo.orientation === 'reverse' ? '反向' : st ? '顺向' : '—',
      geoCell(r.char, v),
      OUTCOME_LABEL[v.order.outcome] ?? v.order.outcome,
      v.order.missing.map((id) => r.char.strokes.find((s) => s.id === id)?.name ?? id).join('；'),
      v.order.message,
    ];
    lines.push(cells.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','));
  }
  return '﻿' + lines.join('\r\n');
}

/** 导出结构化 JSON（含原始轨迹与两套解释的完整判定） */
export function buildDetailsJson(sessions: SessionMap): string {
  const payload = {
    tool: '笔顺对照练字台（本地版）',
    exportedAt: new Date().toISOString(),
    ruleProfiles: CHARACTERS.map((c) => ({
      charId: c.id,
      char: c.char,
      profiles: c.profiles.map((p) => ({ id: p.id, name: p.name, orderText: p.orderText, description: p.description })),
    })),
    sessions: CHARACTERS.filter((c) => (sessions[c.id]?.length ?? 0) > 0).map((c) => {
      const attempts = sessions[c.id];
      const evalA = evaluateCharacter(c, attempts, c.profiles[0]);
      const evalB = evaluateCharacter(c, attempts, c.profiles[1]);
      return {
        charId: c.id,
        char: c.char,
        attempts: attempts.map((a, i) => ({
          id: a.id,
          createdAt: new Date(a.createdAt).toISOString(),
          source: a.source,
          sampleLabel: a.sampleLabel ?? null,
          points: a.points,
          verdictA: evalA.verdicts[i] ? serializeVerdict(evalA.verdicts[i]) : null,
          verdictB: evalB.verdicts[i] ? serializeVerdict(evalB.verdicts[i]) : null,
        })),
      };
    }),
  };
  return JSON.stringify(payload, null, 2);
}

function serializeVerdict(v: AttemptVerdict) {
  return {
    geo: {
      status: v.geo.status,
      strokeId: v.geo.strokeId,
      orientation: v.geo.orientation,
      reversed: v.geo.reversed,
      landedOther: v.geo.landedOther,
      jumpLike: v.geo.jumpLike,
      wasPending: v.geo.wasPending,
      resolvedBy: v.geo.resolvedBy ?? null,
    },
    order: {
      profileId: v.order.profileId,
      outcome: v.order.outcome,
      missing: v.order.missing,
      message: v.order.message,
      allowedNext: v.order.allowedNext,
      committed: v.order.committed,
    },
    summary: v.summary,
  };
}

/** 导出一页（可打印）练习稿 + 本次核对明细的自包含 HTML */
export function buildPracticeHtml(
  sheetCharIds: string[],
  sessions: SessionMap,
  opts: { autoPrint?: boolean } = {},
): string {
  const sheetChars = sheetCharIds.map((id) => getCharacter(id));
  const rows = buildRows(sessions);
  const stamp = new Date();
  const dateStr = `${stamp.getFullYear()} 年 ${stamp.getMonth() + 1} 月 ${stamp.getDate()} 日`;
  const summary = summarizeSessions(sessions);
  const cov = packCoverage(sessions);
  const covLine = [
    `<b>王 · 收尾过早</b>：${cov.wangEarly ? '✓ 已含本次核对' : '○ 本次未载入示例（可手动比划）'}`,
    `<b>从 · 笔序可交换</b>：${cov.congSwap ? '✓ 已含本次核对' : '○ 本次未载入示例（可手动比划）'}`,
  ].join('　');

  const cards = sheetChars.map((c) => {      const [pa, pb] = c.profiles;
      return `
      <section class="card">
        <div class="card-head">
          <div class="char-title"><span class="hanzi">${c.char}</span><span class="pinyin">${c.pinyin}</span><span class="ctitle">${esc(c.title)}</span></div>
        </div>
        <div class="grid-wrap">${gridSvgString(c)}</div>
        <table class="order-table">
          <tr><th class="tag-a">解释甲</th><td>${esc(pa.orderText)}</td></tr>
          <tr><th class="tag-b">解释乙</th><td>${esc(pb.orderText)}</td></tr>
          <tr><th>差异</th><td>${esc(pb.diffNote)}</td></tr>
        </table>
      </section>`;
    })
    .join('');

  const detailRows = rows
    .map((r) => {
      const v = r.v;
      const outcomeClass =
        v.order.outcome === 'closing-early' || v.order.outcome === 'early' || v.order.outcome === 'duplicate'
          ? 'bad'
          : v.order.outcome === 'swap'
            ? 'swap'
            : v.order.outcome === 'pending'
              ? 'wait'
              : 'ok';
      return `<tr>
        <td class="nowrap">${r.char.char}</td>
        <td class="nowrap">${r.attemptIndex + 1}</td>
        <td class="nowrap">${formatTime(r.createdAt)}</td>
        <td>${esc(r.source)}</td>
        <td class="nowrap">${r.profileLabel}</td>
        <td>${esc(geoCell(r.char, v))}</td>
        <td><span class="badge ${outcomeClass}">${OUTCOME_LABEL[v.order.outcome] ?? v.order.outcome}</span></td>
        <td class="msg">${esc(v.order.message)}</td>
      </tr>`;
    })
    .join('');

  const summaryLine =
    summary.length > 0
      ? summary.map((s) => `${s.char}（${s.count} 笔${s.sampleTitles.length ? `·${s.sampleTitles.map(esc).join('、')}` : ''}）`).join('；')
      : '（本次尚无比划记录）';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>笔顺对照练习稿与核对明细</title>
<style>
  * { box-sizing: border-box; }
  body { margin:0; padding: 10mm 12mm; color:#2b2620; background:#fff;
    font-family: "PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif; font-size: 11px; line-height: 1.55; }
  .toolbar { position: fixed; right: 16px; top: 16px; z-index: 10; }
  .toolbar button { font-size: 14px; padding: 8px 18px; border: 1px solid #b03a2e; background:#b03a2e; color:#fff; border-radius: 8px; cursor: pointer; }
  h1 { font-size: 22px; margin: 0 0 4px; letter-spacing: 2px; }
  .sub { color:#6f665a; margin: 0 0 10px; }
  .meta { display:flex; flex-wrap: wrap; gap: 18px; border-top: 2px solid #2b2620; border-bottom: 1px solid #2b2620; padding: 7px 0; margin-bottom: 14px; }
  .meta span { white-space: nowrap; }
  .blank { display:inline-block; min-width: 90px; border-bottom: 1px solid #8a8175; height: 16px; }
  h2 { font-size: 15px; margin: 18px 0 10px; padding-left: 8px; border-left: 4px solid #b03a2e; }
  .sheet-grid { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 7mm 9mm; }
  .card { border: 1px solid #d8cdb8; border-radius: 6px; padding: 8px 10px; break-inside: avoid; page-break-inside: avoid; }
  .card-head { margin-bottom: 4px; }
  .char-title { display:flex; align-items: baseline; gap: 8px; }
  .hanzi { font-size: 26px; font-weight: 700; color:#2b2620; }
  .pinyin { color:#b03a2e; font-size: 12px; }
  .ctitle { color:#6f665a; font-size: 11px; }
  .grid-wrap { max-width: 150px; margin: 0 auto; }
  .order-table { width:100%; border-collapse: collapse; margin-top: 6px; font-size: 10.5px; }
  .order-table th { width: 46px; text-align:center; border:1px solid #ddd2bd; background:#f4eee1; padding: 3px 4px; font-weight: 600; }
  .order-table td { border:1px solid #ddd2bd; padding: 3px 6px; }
  .tag-a { color:#1d4ed8; } .tag-b { color:#0f766e; }
  .details { page-break-before: always; }
  table.detail { width:100%; border-collapse: collapse; font-size: 10px; }
  table.detail th, table.detail td { border:1px solid #d8cdb8; padding: 4px 6px; vertical-align: top; text-align:left; }
  table.detail th { background:#f4eee1; }
  td.nowrap, th.nowrap { white-space: nowrap; }
  td.msg { min-width: 260px; }
  .badge { display:inline-block; padding: 1px 7px; border-radius: 999px; font-size: 10px; white-space: nowrap; }
  .badge.ok { background:#e3f2ec; color:#0f766e; }
  .badge.swap { background:#e6eefc; color:#1d4ed8; }
  .badge.bad { background:#fbe7e3; color:#b03a2e; }
  .badge.wait { background:#fdf3e0; color:#b45309; }
  .session-line { background:#faf6ec; border:1px dashed #c9bfa9; border-radius:6px; padding:6px 10px; margin: 6px 0 10px; }
  .foot { margin-top: 16px; color:#9a8d76; font-size: 10px; text-align:center; }
  @media print {
    body { padding: 0; }
    .toolbar { display: none; }
    .card { border-color: #bbb; }
    .details { page-break-before: always; }
    @page { size: A4; margin: 12mm; }
  }
</style>
</head>
<body>
  <div class="toolbar"><button onclick="window.print()">打印 / 另存为 PDF</button></div>
  <h1>笔顺对照练习稿与课堂核对明细</h1>
  <p class="sub">写字课 · 两种笔顺解释对照 · 字与笔道数据均为本地内置</p>
  <div class="meta">
    <span>班级：<i class="blank"></i></span>
    <span>姓名：<i class="blank"></i></span>
    <span>日期：${dateStr}</span>
    <span>本次记录：${esc(summaryLine)}</span>
  </div>

  <h2>一、带编号练习稿（红点数字＝起笔顺序，箭头＝运笔方向）</h2>
  <div class="sheet-grid">${cards || '<p>未选择练习字。</p>'}</div>

  <section class="details">
    <h2>二、本次核对明细（同一段比划分别按两套解释重核）</h2>
    <div class="session-line">课堂示例覆盖：${covLine}</div>
    <table class="detail">
      <thead><tr>
        <th>字</th><th>#</th><th>时间</th><th>来源</th><th>规则</th><th>笔道识别</th><th>顺序判定</th><th>判定说明</th>
      </tr></thead>
      <tbody>${detailRows || '<tr><td colspan="8">本次还没有核对记录。</td></tr>'}</tbody>
    </table>
  </section>

  <p class="foot">由「笔顺对照练字台」本地生成 · 几何匹配与规则核对均在本机完成 · ${stamp.toLocaleString('zh-CN')}</p>
  ${opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.print();},400);});<\/script>' : ''}
</body>
</html>`;
}

/** 规定的两个课堂示例是否都已在会话中 */
export function packCoverage(sessions: SessionMap): { wangEarly: boolean; congSwap: boolean } {
  const wang = sessions.wang ?? [];
  const cong = sessions.cong ?? [];
  return {
    wangEarly: wang.some((a) => a.sampleId === 'wang-early'),
    congSwap: cong.some((a) => a.sampleId === 'cong-swap'),
  };
}
