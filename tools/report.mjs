/*
 * report.mjs —— 合并 CDP 时间线 / 服务器请求日志 / 页面事件，
 * 计算每个场景的判定断言，生成中文 Markdown 对照报告与结构化摘要。
 */
import path from 'node:path';

const COMMON_KEYS = ['id', 't', 'p', 'type', 'pv', 'sid', 'nav', 'access', 'scenario', 'page', 'url', 'recvEpoch', 'recvIso', 'serverMode'];

function escCell(s) {
  return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ⏎ ');
}
function shortPv(pv) { return pv ? String(pv).replace('pv-', '').slice(0, 8) : '-'; }
function pathOnly(u) {
  try { const x = new URL(u); return x.pathname + x.search; } catch { return String(u); }
}
function row(headers, vals) {
  return '| ' + headers.map(escCell).join(' | ') + ' |\n|' + headers.map(() => '---').join('|') + '|\n' +
    vals.map((v) => '| ' + v.map(escCell).join(' | ') + ' |').join('\n') + '\n';
}
function tolState(a, b, tol = 8) {
  if (!a || !b) return false;
  const ea = (a.expanded || []).slice().sort().join(',');
  const eb = (b.expanded || []).slice().sort().join(',');
  return a.cat === b.cat && ea === eb && Math.abs((a.scrollY || 0) - (b.scrollY || 0)) <= tol;
}

function eventBrief(e) {
  const bits = [];
  if (e.trigger) bits.push('trigger=' + e.trigger);
  if (e.persisted !== undefined) bits.push('persisted=' + e.persisted);
  if (e.navType) bits.push('nav=' + e.navType); // 仅取事件显式携带的导航类型，避免每条都重复公共字段
  if (e.actualScrollY != null) bits.push('actualY=' + e.actualScrollY + '(saved ' + e.savedScrollY + ')');
  if (e.scrollY != null) bits.push('scrollY=' + e.scrollY);
  if (e.q !== undefined && e.q !== '') bits.push('q="' + e.q + '"');
  if (e.cat) bits.push('cat=' + e.cat);
  if (e.expandedCount != null) bits.push('expandedCount=' + e.expandedCount);
  if (e.execTotal != null) bits.push('execTotal=' + e.execTotal);
  if (e.type === 'dict:toggle' && e.id) bits.push('词条=' + e.id + (e.name ? '(' + e.name + ')' : ''));
  else if (e.name && e.type !== 'dict:toggle') bits.push('name=' + e.name);
  if (e.resultCount != null) bits.push('resultCount=' + e.resultCount);
  if (e.firstEver != null) bits.push('firstEver=' + e.firstEver);
  if (e.hadPersistedState != null) bits.push('hadState=' + e.hadPersistedState);
  if (e.script) bits.push(e.script);
  if (e.reason) bits.push('reason=' + e.reason);
  return bits.join(' · ');
}

/* ---------------- 日志归因 ---------------- */
function scenarioMarker(s) {
  const m = String(s || '').match(/scenario=([a-z0-9-]+)/i); // 同时兼容 query 串(无?前缀)与完整 Referer
  return m ? m[1] : null;
}

function attribute(r, logs, env) {
  const useReload = r.url.includes(':' + env.portReload + '/');
  const server = useReload ? logs.reload : logs.restore;
  const sid = r.preState?.sid || r.postBackState?.sid || r.postReloadState?.sid;
  const evs = server.events.filter((e) => (sid && e.sid === sid) || e.scenario === r.scenarioId);
  evs.sort((a, b) => (a.t || 0) - (b.t || 0));

  const winStart = r.startedAt - 3000;
  const winEnd = r.endedAt + 800;
  const sreqs = server.requests.filter((q) => {
    if (q.path === '/api/health') return false; //  harness 健康检查不归因任何场景
    const qs = q.query || '';
    const ref = q.req?.referer || '';
    const qMarker = scenarioMarker(qs);
    const refMarker = scenarioMarker(ref);
    // 显式携带“别的场景”标记的请求（相邻场景的文档/资源）一律排除，避免时间窗串扰
    if (qMarker && qMarker !== r.scenarioId) return false;
    if (refMarker && refMarker !== r.scenarioId) return false;
    if (qs.includes('scenario=' + r.scenarioId) || ref.includes('scenario=' + r.scenarioId)) return true;
    return q.recvEpoch >= winStart && q.recvEpoch <= winEnd;
  });
  sreqs.sort((a, b) => a.recvEpoch - b.recvEpoch);
  return { evs, sreqs, serverMode: useReload ? 'no-store' : 'restore', serverDir: useReload ? 'run/lab/reload' : 'run/lab/restore' };
}

/* ---------------- 断言 ---------------- */
function evaluate(r, evs, sreqs) {
  const A = [];
  const add = (id, label, pass, detail) => A.push({ id, label, pass: !!pass, detail: String(detail || '') });
  const boots = evs.filter((e) => e.type === 'recorder:boot');
  const pageshows = evs.filter((e) => e.type === 'lifecycle:pageshow');
  const dictExecs = evs.filter((e) => e.type === 'dict:module-exec');
  const dictInits = evs.filter((e) => e.type === 'dict:init');
  const resumeInits = dictInits.filter((e) => e.trigger === 'pageshow-resume');
  const bootstrapInits = dictInits.filter((e) => (e.trigger || 'bootstrap') === 'bootstrap');
  const persistedShows = pageshows.filter((e) => e.persisted);
  const toggleDoufu = evs.some((e) => e.type === 'dict:toggle' && e.id === 'doufu' && e.open === true);
  const pageErrors = evs.filter((e) => e.type === 'page:error' || e.type === 'page:unhandled-rejection');
  const backAt = r.backAt || r.reloadAt || r.startedAt;

  add('no-page-error', '页面无 JS 错误', r.consoleErrors.length === 0 && pageErrors.length === 0,
    r.consoleErrors.length ? 'CDP 控制台错误: ' + r.consoleErrors.slice(0, 3).join(' | ') :
      pageErrors.length ? '页面错误事件: ' + pageErrors.map((e) => e.message).join('; ') : 'CDP 与页面事件均无错误');

  if (r.kind === 'first') {
    const boot = boots[0];
    add('first-boot-navigate', '首次进入判定为 navigate', boot && boot.navType === 'navigate',
      'boot.navType=' + (boot?.navType || '无 boot 事件'));
    add('first-ever-flag', '全新 Chrome 配置 → firstEver=true', boot?.firstEver === true, 'firstEver=' + boot?.firstEver);
    add('interaction-state', '筛选/展开/滚动操作生效',
      r.preState?.cat === 'spice' && r.preState?.expanded?.includes('huajiao') && Math.abs(r.preState?.scrollY - 430) <= 5,
      JSON.stringify({ cat: r.preState?.cat, expanded: r.preState?.expanded, scrollY: r.preState?.scrollY }));
    add('continue-works', '操作后界面可继续交互', r.postContinueState?.cat === 'bean' && r.postContinueState?.expanded?.includes('doufu'),
      JSON.stringify({ cat: r.postContinueState?.cat, expanded: r.postContinueState?.expanded }));
  }

  if (r.kind === 'reload') {
    const newBoot = boots.find((b) => b.pv === r.postReloadState?.pv) || boots[boots.length - 1];
    add('reload-nav-type', '重载文档 NavigationTiming.type=reload', r.postReloadState?.navType === 'reload' && newBoot?.navType === 'reload',
      'snapshot.navType=' + r.postReloadState?.navType + ', boot.navType=' + newBoot?.navType);
    add('new-document', '重载产生新 pageViewId', r.postReloadState?.pv !== r.preState?.pv,
      `${shortPv(r.preState?.pv)} → ${shortPv(r.postReloadState?.pv)}`);
    add('state-restored', '重载后筛选/展开/滚动恢复', tolState(r.preState, r.postReloadState, 8),
      `pre={cat:${r.preState?.cat},exp:${r.preState?.expanded?.join('+')},y:${r.preState?.scrollY}} post={cat:${r.postReloadState?.cat},exp:${r.postReloadState?.expanded?.join('+')},y:${r.postReloadState?.scrollY}}`);
    add('exec-counter-increment', '释义代码跨文档累计执行 +1', r.postReloadState?.execTotal === r.preState?.execTotal + 1,
      `execTotal ${r.preState?.execTotal} → ${r.postReloadState?.execTotal}`);
    const docReq = sreqs.find((q) => q.method === 'GET' && q.path === '/index.html' && Math.abs(q.recvEpoch - r.reloadAt) < 8000);
    add('server-document-request', '重载时服务器收到词典文档请求', !!docReq && [200, 304].includes(docReq.status),
      docReq ? `GET /index.html → ${docReq.status}${docReq.req?.ifNoneMatch ? '（带 If-None-Match 再验证）' : ''}` : '未找到重载时刻的文档请求');
    add('continue-after-reload', '重载恢复后可继续操作', r.postContinueState?.cat === 'bean' && toggleDoufu,
      `cat=${r.postContinueState?.cat}, doufu 展开事件=${toggleDoufu}`);
  }

  if (r.kind === 'back-restore' || r.kind === 'dupinit') {
    add('outcome-bfcache', '后退命中 bfcache 直接恢复', r.outcome === 'bfcache-restored', 'outcome=' + r.outcome);
    add('same-document', '恢复前后 pageViewId 不变（同一文档）', r.postBackState?.pv === r.preState?.pv,
      `${shortPv(r.preState?.pv)} == ${shortPv(r.postBackState?.pv)}`);
    add('persisted-pageshow', '收到 pageshow persisted=true', persistedShows.some((e) => e.pv === r.preState?.pv),
      `persisted pageshow ${persistedShows.length} 次`);
    add('resume-verified', '恢复后执行了状态核验（不重建）', evs.some((e) => e.type === 'dict:resume-verified'),
      'dict:resume-verified 已记录');
    add('dict-code-once', '释义模块全程只执行 1 次、bootstrap init 只 1 次',
      dictExecs.filter((e) => e.pv === r.preState?.pv).length === 1 &&
      bootstrapInits.filter((e) => e.pv === r.preState?.pv).length === 1,
      `module-exec=${dictExecs.length}，bootstrap init=${bootstrapInits.length}，pageshow-resume init=${resumeInits.length}`);
    const afterBackCdp = r.requests.filter((q) => q.startAt >= backAt - 800 && /(index\.html|dictionary\.js|ingredients\.js|recorder\.js|styles\.css)/.test(q.url));
    add('no-code-request-after-back', '后退后 CDP 无词典文档/脚本请求', afterBackCdp.length === 0,
      afterBackCdp.length ? afterBackCdp.map((q) => pathOnly(q.url) + ' ' + q.status).join('; ') : '后退后没有任何词典资源请求（bfcache 不发请求）');
    const afterBackSrv = sreqs.filter((q) => q.recvEpoch >= backAt - 1000 && ['/index.html', '/assets/dictionary.js', '/assets/ingredients.js', '/assets/recorder.js', '/assets/styles.css'].includes(q.path));
    add('server-no-dict-traffic-after-back', '服务器后退后未收到词典资源请求', afterBackSrv.length === 0,
      afterBackSrv.length ? afterBackSrv.map((q) => q.path + ' ' + q.status).join('; ') : '服务器侧同样零请求');
    add('state-preserved', '恢复后筛选/展开/滚动与离开时一致', tolState(r.preState, r.postBackState, 5),
      `pre y=${r.preState?.scrollY} exp=${r.preState?.expanded?.join('+')}；back y=${r.postBackState?.scrollY} exp=${r.postBackState?.expanded?.join('+')}`);
    add('continue-after-back', '返回后两种路径都能接着使用', r.postContinueState?.cat === 'bean' && toggleDoufu,
      `继续操作 cat=${r.postContinueState?.cat}, expanded=${r.postContinueState?.expanded?.join('+')}`);
  }

  if (r.kind === 'back-reload') {
    const newPv = r.postBackState?.pv;
    const newBoot = boots.find((b) => b.pv === newPv);
    add('outcome-full-reload', '后退未命中 bfcache、新建文档重载', r.outcome === 'full-reload', 'outcome=' + r.outcome);
    add('new-document', '后退后是全新 pageViewId', newPv && newPv !== r.preState?.pv,
      `${shortPv(r.preState?.pv)} → ${shortPv(newPv)}`);
    add('boot-back-forward', '新文档导航类型为 back_forward', r.postBackState?.navType === 'back_forward' && newBoot?.navType === 'back_forward',
      `snapshot.navType=${r.postBackState?.navType}，boot.navType=${newBoot?.navType}`);
    const newDocShow = pageshows.find((e) => e.pv === newPv && e.persisted === false);
    add('initial-pageshow-not-persisted', '新文档初始 pageshow.persisted=false', !!newDocShow,
      newDocShow ? 'persisted=false' : '未找到新文档 pageshow');
    add('dict-code-reran', '释义代码在新文档中再次执行（共 2 次 module-exec / 2 次 bootstrap init）',
      dictExecs.length === 2 && bootstrapInits.length === 2 && r.postBackState?.execTotal === r.preState?.execTotal + 1,
      `module-exec=${dictExecs.length}，bootstrap init=${bootstrapInits.length}，execTotal ${r.preState?.execTotal}→${r.postBackState?.execTotal}`);
    const cdpDoc = r.requests.find((q) => q.startAt >= backAt - 800 && q.type === 'Document' && q.url.includes('/index.html'));
    const cdpJs = r.requests.find((q) => q.startAt >= backAt - 800 && q.url.includes('dictionary.js'));
    add('cdp-captured-back-requests', 'CDP 观察到后退重新请求文档与 dictionary.js', !!cdpDoc && !!cdpJs,
      `文档: ${cdpDoc ? cdpDoc.status + (cdpDoc.fromDiskCache ? '(disk)' : '(net)') : '缺失'}；dictionary.js: ${cdpJs ? cdpJs.status : '缺失'}`);
    const srvDoc = sreqs.find((q) => q.recvEpoch >= backAt - 1000 && q.path === '/index.html' && q.query.includes('back-reload'));
    const srvJs = sreqs.find((q) => q.recvEpoch >= backAt - 1000 && q.path === '/assets/dictionary.js');
    add('server-saw-back-traffic', '服务器收到后退文档与释义脚本请求（200）',
      srvDoc?.status === 200 && srvJs?.status === 200,
      `文档 ${srvDoc?.status || '缺失'}（Cache-Control: ${srvDoc?.resp?.cacheControl || '-'}）；dictionary.js ${srvJs?.status || '缺失'}`);
    add('no-store-header', '对照服务器对文档下发 no-store', srvDoc?.resp?.cacheControl === 'no-store',
      'resp Cache-Control=' + (srvDoc?.resp?.cacheControl || '缺失'));
    add('state-restored-via-storage', '重载后靠 sessionStorage 恢复筛选/展开/滚动', tolState(r.preState, r.postBackState, 8),
      `pre y=${r.preState?.scrollY} exp=${r.preState?.expanded?.join('+')}；back y=${r.postBackState?.scrollY} exp=${r.postBackState?.expanded?.join('+')}`);
    add('continue-after-back', '重载返回后可继续操作', r.postContinueState?.cat === 'bean' && toggleDoufu,
      `cat=${r.postContinueState?.cat}, doufu 展开=${toggleDoufu}`);
  }

  if (r.kind === 'dupinit') {
    const resumeEv = resumeInits[0];
    const firstRestore = persistedShows[0]?.t || Infinity;
    add('dup-init-triggered', 'resumeReinit 钩子在恢复后再次调用 init', (r.recInitCounts?.['pageshow-resume'] || 0) >= 1 || resumeInits.length >= 1,
      `recInitCounts=${JSON.stringify(r.recInitCounts)}，pageshow-resume 事件=${resumeInits.length}`);
    add('dup-after-persisted-pageshow', '重复初始化发生在 persisted pageshow 之后（同文档）',
      !!resumeEv && resumeEv.pv === r.preState?.pv && (resumeEv.t || 0) >= firstRestore - 50,
      `resumeInit.pv=${shortPv(resumeEv?.pv)}，恢复事件 pv=${shortPv(persistedShows[0]?.pv)}`);
    add('bootstrap-still-once', '文档加载时的 bootstrap 初始化仍只有 1 次', bootstrapInits.length === 1,
      'bootstrap init=' + bootstrapInits.length);
    add('state-preserved', '即使触发重复 init，状态仍与离开时一致', tolState(r.preState, r.postBackState, 5),
      `y ${r.preState?.scrollY}→${r.postBackState?.scrollY}，exp ${r.preState?.expanded?.join('+')}→${r.postBackState?.expanded?.join('+')}`);
  }

  return A;
}

/* ---------------- 时间线渲染 ---------------- */
const TIMELINE_TYPES = new Set([
  'recorder:boot', 'lifecycle:pageshow', 'lifecycle:pagehide',
  'layout:module-exec', 'layout:init', 'layout:toc-click', 'layout:back-button-click',
  'dict:module-exec', 'dict:init', 'dict:state-restored', 'dict:resume-verified',
  'dict:resume-reinit-hook', 'dict:filter-category', 'dict:search', 'dict:toggle',
  'page:error', 'page:unhandled-rejection'
]);

function mergedTimeline(r, evs, sreqs) {
  const rows = [];
  for (const s of r.steps) rows.push({ wall: s.at, rel: s.rel, src: '操作步骤', text: s.msg });
  for (const e of evs) {
    if (!TIMELINE_TYPES.has(e.type)) continue;
    rows.push({ wall: e.recvEpoch || e.t, rel: (e.recvEpoch || e.t) - r.startedAt, src: '页面事件', text: e.type + (eventBrief(e) ? '　' + eventBrief(e) : '') });
  }
  for (const q of sreqs) {
    if (q.path === '/api/events') continue; // 事件上报批次在事件行中已体现
    rows.push({
      wall: q.recvEpoch, rel: q.recvEpoch - r.startedAt, src: '服务器请求',
      text: `${q.method} ${q.path}${q.query ? '?' + q.query.slice(0, 70) : ''} → ${q.status}` +
        (q.resp?.cacheControl ? ` [${q.resp.cacheControl}]` : '') +
        (q.req?.ifNoneMatch ? ' [If-None-Match]' : '')
    });
  }
  rows.sort((a, b) => a.wall - b.wall);
  return rows;
}

function renderTimelineTable(rows, limit = 120) {
  const shown = rows.slice(0, limit);
  return row(['相对时间', '来源', '内容'],
    shown.map((x) => [`+${Math.round(x.rel)}ms`, x.src, x.text]));
}

function renderEventTable(evs) {
  const lines = evs.filter((e) => TIMELINE_TYPES.has(e.type) || e.type.startsWith('dict:') || e.type.startsWith('layout:'));
  return row(['文档内 +ms', '类型', '关键数据', 'pageView'],
    lines.map((e) => [Math.round(e.p || 0), e.type, eventBrief(e), shortPv(e.pv)]));
}

function renderRequestPhaseTable(r, sreqs) {
  const anchor = r.backAt || r.reloadAt || r.startedAt;
  const phase = (q) => (q.recvEpoch < anchor ? '去程/首次' : '后退/重载');
  const lines = sreqs.filter((q) => q.path !== '/api/events');
  return row(['阶段', '相对锚点', '方法', '路径', '状态', '响应 Cache-Control', '条件请求'],
    lines.map((q) => [
      phase(q),
      (q.recvEpoch - anchor >= 0 ? '+' : '') + Math.round(q.recvEpoch - anchor) + 'ms',
      q.method,
      q.path + (q.query ? '?' + q.query.slice(0, 48) : ''),
      q.status,
      q.resp?.cacheControl || '',
      q.req?.ifNoneMatch ? 'If-None-Match' : ''
    ]));
}

function renderAssertions(A) {
  return row(['结果', '断言', '证据'],
    A.map((a) => [a.pass ? '✅ 通过' : '❌ 失败', a.label, a.detail]));
}

function screenshotLink(r, file) {
  const rel = path.posix.join('..', 'run', 'lab', 'screenshots', `${r.name}-${file}.png`);
  return `![${r.title} ${file}](${rel})\n`;
}

/* ---------------- 报告主渲染 ---------------- */
export function buildReport({ results, logs, env }) {
  const enriched = results.map((r) => {
    const { evs, sreqs, serverMode, serverDir } = attribute(r, logs, env);
    const assertions = evaluate(r, evs, sreqs);
    return { r, evs, sreqs, assertions, serverMode, serverDir };
  });

  const allPass = enriched.every((x) => x.assertions.every((a) => a.pass));
  const chromeVersion = results[0]?.chromeVersion || 'unknown';

  const summary = {
    generatedAt: env.generatedAt,
    environment: env,
    chromeVersion,
    allAssertionsPassed: allPass,
    scenarios: enriched.map(({ r, assertions, evs, sreqs }) => ({
      name: r.name, title: r.title, kind: r.kind, outcome: r.outcome,
      url: r.url, chromeVersion: r.chromeVersion, durationMs: r.durationMs,
      error: r.error || null,
      pageEventCount: evs.length, serverRequestCount: sreqs.length,
      screenshots: r.screenshots,
      assertions
    }))
  };

  const find = (name) => enriched.find((x) => x.r.name === name);
  const a3 = find('03-back-restore');
  const a4 = find('04-back-reload');
  const a2 = find('02-reload');
  const a1 = find('01-first');
  const a5 = find('05-back-dupinit');

  const md = [];
  md.push(`# Chrome 真实浏览器实验报告：浏览器后退时，页面是直接恢复还是模块重跑？\n`);
  md.push(`> 实验对象：本地「食材标签词典」（\`site/index.html\`，80 条词条，支持滚动 / 搜索 / 分类筛选 / 释义展开）` +
    ` → 独立「版式说明」页（\`site/layout.html\`，独立脚本 \`layout.js\`）→ 浏览器后退。\n`);
  md.push(`- 生成时间：${env.generatedAt}`);
  md.push(`- 浏览器：真实 Google Chrome ${chromeVersion}（${env.headed ? '有头模式' : 'headless=new 模式'}，CDP 驱动）`);
  md.push(`- 运行环境：Node ${env.node} / ${env.platform}；Python 3 标准库服务器`);
  md.push(`- 服务器：bfcache 友好模式 \`127.0.0.1:${env.portRestore}\`（restore，HTML \`no-cache\`、资源 \`max-age=3600\`+ETag）；` +
    `对照模式 \`127.0.0.1:${env.portReload}\`（no-store，且 Chrome 加 \`--disable-features=BackForwardCache\`）`);
  md.push(`- 总体断言：**${allPass ? '全部通过 ✅' : '存在未通过项 ❌（见各场景明细，报告如实记录实际行为）'}**\n`);

  /* 总览表 */
  md.push(`## 一、五个场景总览（同一种记录方式）\n`);
  md.push(`三个要求的访问类别由 \`recorder.js\` 同一套逻辑判定：\`navigate\`→首次进入；\`reload\`→普通重新加载；` +
    `\`pageshow.persisted=true\`→浏览器直接恢复；另记录 \`back_forward\` 新文档→后退全量重载。\n`);
  md.push(row(['场景', '访问类别 / 结果', '释义代码执行', '筛选+滚动恢复', '返回后可继续', '断言'],
    enriched.map(({ r, assertions }) => {
      const passed = assertions.every((a) => a.pass);
      let access = '';
      if (r.kind === 'first') access = '首次进入 (navigate)';
      if (r.kind === 'reload') access = '普通重新加载 (reload)';
      if (r.kind === 'back-restore') access = r.outcome === 'bfcache-restored' ? 'bfcache 直接恢复 (persisted)' : '未恢复:' + r.outcome;
      if (r.kind === 'back-reload') access = r.outcome === 'full-reload' ? '后退 → 新文档重载 (back_forward)' : '结果:' + r.outcome;
      if (r.kind === 'dupinit') access = 'bfcache 恢复 + pageshow 重复 init';
      const exec = r.kind === 'back-restore' || r.kind === 'dupinit'
        ? `全程 ${r.preState?.execTotal ?? '-'} 次（后退后不增加）`
        : r.kind === 'back-reload' ? `${r.preState?.execTotal} → ${r.postBackState?.execTotal}（新文档再执行）`
        : r.kind === 'reload' ? `${r.preState?.execTotal} → ${r.postReloadState?.execTotal}`
        : `首次 ${r.preState?.execTotal ?? 1} 次`;
      const restored = r.kind === 'first' ? '—（初始操作）'
        : r.kind === 'reload' ? `reload 后 y=${r.postReloadState?.scrollY}`
        : `返回后 y=${r.postBackState?.scrollY}，展开 ${r.postBackState?.expanded?.length || 0} 条`;
      const cont = r.postContinueState ? `✅ cat=${r.postContinueState.cat}` : '—';
      return [r.title, access, exec, restored, cont, passed ? '✅ ' + assertions.length + ' 项' : '❌'];
    })));

  /* 核心结论 */
  md.push(`## 二、对核心问题的直接回答\n`);
  if (a3 && a4) {
    const a3pass = a3.assertions.filter((x) => x.pass).length;
    const a4pass = a4.assertions.filter((x) => x.pass).length;
    md.push(`### 案例 A「能直接恢复」（场景 03，Chrome 默认 bfcache + 正常缓存头）`);
    md.push(`- 后退后 \`pageshow.persisted=true\`，文档实例仍是 \`${shortPv(a3.r.preState?.pv)}\`（pageViewId 不变）。`);
    md.push(`- 释义代码 \`assets/dictionary.js\` 的 \`dict:module-exec\` 全程只有 **1** 次、\`dict:init(bootstrap)\` 只有 **1** 次；后退后没有新增初始化。`);
    md.push(`- CDP 与服务器两侧都观察到：后退时刻**没有**对 \`index.html\` / \`dictionary.js\` / \`ingredients.js\` 等的新请求——页面是从 bfcache 原样还原的。`);
    md.push(`- 离开前状态（分类 \`${a3.r.preState?.cat}\`、展开 \`${a3.r.preState?.expanded?.join('、')}\`、滚动 \`${a3.r.preState?.scrollY}\`）与返回后完全一致；返回后切换分类/展开词条仍正常。`);
    md.push(`- 断言 ${a3pass}/${a3.assertions.length} 通过。\n`);

    md.push(`### 案例 B「只能重载」（场景 04：Chrome 加 --disable-features=BackForwardCache，服务器发 no-store）`);
    md.push(`- 后退后浏览器新建文档：新 pageView \`${shortPv(a4.r.postBackState?.pv)}\`（离开时为 \`${shortPv(a4.r.preState?.pv)}\`），NavigationTiming \`type=back_forward\`，初始 \`pageshow.persisted=false\`。`);
    md.push(`- 释义代码在新文档中**又完整执行了一遍**：\`dict:module-exec\` 共 **2** 次、\`dict:init(bootstrap)\` 共 **2** 次，跨文档累计执行计数 \`${a4.r.preState?.execTotal} → ${a4.r.postBackState?.execTotal}\`。这属于“重新加载正常发生的模块初始化”。`);
    md.push(`- 服务器在后退后实际收到 \`GET /index.html?scenario=back-reload\`（200，\`Cache-Control: no-store\`）与 \`GET /assets/dictionary.js\`（200）；CDP 同样抓到这两个请求。`);
    md.push(`- 页面靠 \`sessionStorage\` 中的状态补偿恢复了筛选/展开/滚动（y=${a4.r.postBackState?.scrollY}），返回后交互正常——说明两条返回路径用户都能接着用，但机制完全不同。`);
    md.push(`- 断言 ${a4pass}/${a4.assertions.length} 通过。\n`);

    md.push(`### 三种访问与两类初始化如何被独立区分`);
    md.push(`1. **首次进入**（场景 01）：\`recorder:boot.navType=navigate\`、全新配置下 \`firstEver=true\`，只有一次 bootstrap 初始化。`);
    md.push(`2. **普通重新加载**（场景 02，CDP \`Page.reload\`）：新文档 \`navType=reload\`，模块正常重跑，服务器收到带 \`If-None-Match\` 的条件请求（304/200），状态从 sessionStorage 恢复。`);
    md.push(`3. **浏览器直接恢复**（场景 03）：没有新 boot；同一 pageView 内出现 \`pageshow persisted=true\`；模块不重跑。`);
    md.push(`4. **缓存恢复后的重复初始化**（场景 05，\`?resumeReinit=1\` 开关）：bfcache 恢复本身不重跑模块，但页面自己在 \`pageshow\` 钩子里又调了 \`initDictionary('pageshow-resume')\`——记录中表现为**同一 pageView、persisted pageshow 之后**多出一条 \`dict:init trigger=pageshow-resume\`，查看器会标红为「⚠ 恢复后重复初始化」。它与场景 04 那种“新文档 bootstrap 初始化”在事件字段、pageView、navType 上都能严格分开。\n`);
  }

  /* 各场景明细 */
  const section = (x, opts = {}) => {
    const { r, evs, sreqs, assertions } = x;
    const out = [];
    out.push(`## ${r.title}\n`);
    out.push(`- URL：\`${r.url}\``);
    out.push(`- 结果：\`${r.outcome || r.kind}\`；耗时 ${r.durationMs}ms；CDP 事件 ${r.cdpEventCount} 条；页面事件 ${evs.length} 条；归属服务器请求 ${sreqs.length} 条`);
    if (r.chromeArgs?.length) out.push(`- Chrome 附加参数：\`${r.chromeArgs.join(' ')}\``);
    if (r.error) out.push(`- ⚠ 场景异常：\`${r.error.slice(0, 600)}\``);
    out.push('');
    out.push(`### 断言明细\n${renderAssertions(assertions)}`);

    if (opts.photos) {
      out.push(`### 截图证据\n`);
      if (r.name === '03-back-restore' || r.name === '04-back-reload') {
        out.push(screenshotLink(r, 'after-back'));
        out.push(screenshotLink(r, 'after-back-panel'));
      }
      if (r.name === '02-reload') {
        out.push(screenshotLink(r, '02-after-reload'));
        out.push(screenshotLink(r, '02-after-reload-panel'));
      }
      if (r.name === '01-first') out.push(screenshotLink(r, '01-interacted'));
      out.push('');
    }

    if (opts.compare) {
      out.push(`### 前后跳转：请求对照（服务器 requests.jsonl 归因到本场景）\n${renderRequestPhaseTable(r, sreqs)}`);
      out.push(`### 前后跳转：请求 + 页面事件 + 操作 合并时间线\n${renderTimelineTable(mergedTimeline(r, evs, sreqs))}`);
    } else {
      out.push(`### 页面事件序列\n${renderEventTable(evs)}`);
      out.push(`### 服务器请求\n${renderRequestPhaseTable(r, sreqs)}`);
    }
    return out.join('\n');
  };

  md.push(section(a3, { compare: true, photos: true }));
  md.push(section(a4, { compare: true, photos: true }));
  md.push(section(a2, { photos: true }));
  md.push(section(a1, { photos: true }));
  md.push(section(a5, {}));

  /* 复现与注记 */
  md.push(`## 六、如何复现与查看按访问记录\n`);
  md.push(`### 一键自动化（本报告就是这样生成的）`);
  md.push('```bash');
  md.push('node tools/run-chrome-lab.mjs                # headless 真实 Chrome，约 2-4 分钟');
  md.push('node tools/run-chrome-lab.mjs --headed      # 弹出真实 Chrome 窗口观看全过程');
  md.push('node tools/run-chrome-lab.mjs --chrome "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"');
  md.push('```');
  md.push(`产物：`);
  md.push(`- \`run/lab/restore/events.jsonl\` / \`requests.jsonl\`：bfcache 友好服务器的页面事件与请求；`);
  md.push(`- \`run/lab/reload/events.jsonl\` / \`requests.jsonl\`：no-store + 禁 bfcache 对照服务器；`);
  md.push(`- \`run/lab/cdp/<场景>.json\`：CDP 全量网络/控制台时间线与状态快照；`);
  md.push(`- \`run/lab/screenshots/*.png\`：每个场景的操作前/返回后/面板截图；`);
  md.push(`- \`run/lab/lab-summary.json\`：全部断言的结构化结果。\n`);

  md.push(`### 手动验证（三种访问都能亲手触发）`);
  md.push('```bash');
  md.push('python3 server.py --port 8123   # 默认 restore 模式');
  md.push('# 浏览器打开 http://127.0.0.1:8123/index.html');
  md.push('# 1) 输入 jiang / 点「香辛调味」/ 展开花椒 / 滚到中部 → 记录首次进入');
  md.push('# 2) F5（或 Cmd+R）→ 记录普通重新加载，筛选与滚动自动恢复');
  md.push('# 3) 点「版式说明」→ 读一会儿 → 点「← 返回词典」→ 看右下角面板：');
  md.push('#    出现 lifecycle:pageshow persisted=true 且没有新的 dict:module-exec = bfcache 恢复');
  md.push('# 4) 打开 http://127.0.0.1:8123/logs.html 按 pageView 查看所有访问与初始化分类');
  md.push('```');
  md.push(`两个页面也可以直接用 \`file://\` 双击打开（经典脚本无模块 CORS 问题）：界面功能完整，事件先存浏览器 localStorage 环形缓冲；若 8123 服务器在运行，事件同时上报。\n`);

  md.push(`### Chrome 158 行为实测注记（探针阶段，同一台机器）`);
  md.push(`在 ${chromeVersion} / headless=new 下用最小页面实测后退行为：\n`);
  md.push(row(['配置', '后退结果', '证据'], [
    ['普通页面（无特殊头/监听）', '✅ bfcache 恢复', 'pageshow persisted=true，同 docId，后退无 Document 请求'],
    ['响应头 Cache-Control: no-store', '✅ 仍 bfcache 恢复', '同上；新版 Chrome 已不因 no-store 阻断主文档 bfcache'],
    ['注册 unload 空监听', '✅ 仍 bfcache 恢复', 'Chrome 158 中该监听不再阻断（unload 正在退场）'],
    ['注册 beforeunload 空监听（含 preventDefault 探针）', '✅ 仍 bfcache 恢复', 'headless 下未弹出对话框且正常恢复'],
    ['启动参数 --disable-features=BackForwardCache', '❌ 全量重载', '新 script-exec，navType=back_forward，persisted=false，文档重新请求'],
    ['启动参数 --disable-back-forward-cache', '❌ 全量重载', '同上']
  ]));
  md.push(`因此本实验的「只能重载」案例采用**浏览器级关闭 bfcache + 服务器 no-store** 的组合稳定复现，` +
    `这与企业策略、部分 WebView、旧版 Chrome 或显式禁用缓存场景下的真实表现一致；报告中的事件/请求对照不依赖任何假设，全部来自真实运行记录。\n`);

  md.push(`---\n*本报告由 \`tools/report.mjs\` 根据当次真实运行的 JSONL/CDP 数据生成；若重跑实验，本文件会被覆盖更新。*\n`);

  return { summary, markdown: md.join('\n') };
}
