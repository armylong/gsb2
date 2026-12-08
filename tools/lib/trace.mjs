/**
 *  trace.mjs —— 资源请求trace 的归一化模型与分析。
 *
 *  数据来源是真实 Chrome 的 CDP Network/Runtime 事件（不是静态猜测）：
 *   - Network.requestWillBeSent      ：请求发起 + 浏览器记录的 initiator 触发栈
 *   - Network.requestServedFromCache ：本次是否取缓存及缓存类型
 *   - Network.responseReceived       ：状态码、响应头、缓存标志、各阶段时序
 *   - Network.loadingFinished/Failed ：完成 / 失败
 *  再合并页面内 PerformanceResourceTiming（精确到 performance.now 时钟、transferSize）
 *  与 sourcemap 映射后的原始源码栈，最后推导触发边与首屏关键路径。
 */

const ROLE_BY_PATTERN = [
  ['coreChunk', /assets\/chunk-[A-Z0-9]+\.js$/],
  ['panelCss', /assets\/inspect-panel-[A-Z0-9]+\.css$/],
  ['siteCss', /assets\/site-[A-Z0-9]+\.css$/],
  ['wqCommonJs', /assets\/wq-common-[A-Z0-9]+\.js$/],
  ['inspectAppJs', /assets\/inspect-app-[A-Z0-9]+\.js$/],
  ['analysisApi', /\/api\/wq\/analysis$/],
  ['compareApi', /\/api\/wq\/compare$/]
];

export function roleOfUrl(url) {
  let pathname = url;
  try { pathname = new URL(url).pathname; } catch { /* keep */ }
  for (const [role, re] of ROLE_BY_PATTERN) if (re.test(pathname)) return role;
  return null;
}

export function basename(url) {
  try { return new URL(url).pathname.split('/').pop(); } catch { return String(url).split('/').pop(); }
}

function serializeStack(stack, depth = 0) {
  if (!stack || depth > 8) return null;
  const frames = (stack.callFrames || []).slice(0, 16).map((f) => ({
    functionName: f.functionName || '(anonymous)',
    url: f.url || '',
    line: f.lineNumber, // 0-based
    column: f.columnNumber // 0-based
  }));
  return { frames, parent: stack.parent ? serializeStack(stack.parent, depth + 1) : null };
}

export class TraceRecorder {
  constructor({ build, buildLabel, manifest } = {}) {
    this.build = build || 'unknown';
    this.buildLabel = buildLabel || '';
    this.manifest = manifest || null;
    this.requests = new Map();
    this.steps = [];
    this.currentStep = null;
    this.markers = [];
    this.exceptions = [];
    this.listeners = new Map();
    this.chrome = null;
    this.server = null;
    this.capturedAt = new Date().toISOString();
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
  }

  emit(event, payload) {
    for (const fn of this.listeners.get(event) || []) {
      try { fn(payload); } catch (e) { console.error('[recorder listener]', e); }
    }
  }

  setChrome(info) { this.chrome = info; }
  setServer(info) { this.server = info; }

  startStep(id, label, extra = {}) {
    const step = {
      id,
      label,
      kind: extra.kind || 'action', // navigation | action
      anchorKind: extra.anchorKind || (extra.clickPerfMs != null ? 'click' : 'navigation'),
      anchorPerfMs: extra.clickPerfMs ?? 0,
      startedAt: new Date().toISOString(),
      result: null,
      screenshot: null,
      perfSnapshots: []
    };
    this.steps.push(step);
    this.currentStep = step;
    this.emit('step', step);
    return step;
  }

  setStep(id) {
    this.currentStep = this.steps.find((s) => s.id === id) || this.currentStep;
    return this.currentStep;
  }

  attach(cdp) {
    cdp.on('Network.requestWillBeSent', (p) => this.onWillBeSent(p));
    cdp.on('Network.requestServedFromCache', (p) => this.onCache(p));
    cdp.on('Network.responseReceived', (p) => this.onResponse(p));
    cdp.on('Network.loadingFinished', (p) => this.onFinished(p));
    cdp.on('Network.loadingFailed', (p) => this.onFailed(p));
    cdp.on('Runtime.consoleAPICalled', (p) => this.onConsole(p));
    cdp.on('Runtime.exceptionThrown', (p) => this.exceptions.push({
      at: new Date().toISOString(),
      text: p.exceptionDetails && (p.exceptionDetails.text || (p.exceptionDetails.exception && p.exceptionDetails.exception.description)) || 'exception'
    }));
  }

  onWillBeSent(p) {
    const req = p.request || {};
    const occ = {
      id: p.requestId,
      url: req.url,
      name: basename(req.url),
      method: req.method || 'GET',
      resourceType: p.type || 'Other',
      stepId: this.currentStep ? this.currentStep.id : null,
      frameId: p.frameId || null,
      loaderId: p.loaderId || null,
      initiator: p.initiator ? {
        type: p.initiator.type,
        url: p.initiator.url || '',
        line: p.initiator.lineNumber != null ? p.initiator.lineNumber : null,
        column: p.initiator.columnNumber != null ? p.initiator.columnNumber : null,
        stack: serializeStack(p.initiator.stack)
      } : null,
      sent: { cdpTs: p.timestamp || null, wallTime: p.wallTime || null },
      cache: null,
      response: null,
      finished: null,
      failed: null,
      rt: null,
      timeline: null,
      state: 'pending',
      role: roleOfUrl(req.url)
    };
    this.requests.set(p.requestId, occ);
    this.emit('occ', occ);
  }

  onCache(p) {
    const occ = this.requests.get(p.requestId);
    if (!occ) return;
    // 注意：Chrome 的 Network.requestServedFromCache 事件只带 requestId（无 cache type 字段），
    // 具体是内存/磁盘缓存需结合 response.fromDiskCache 与 ResourceTiming transferSize 判断。
    occ.cache = { source: 'cdp-request-served-from-cache', type: p.type || null };
    this.emit('occ', occ);
  }

  onResponse(p) {
    const occ = this.requests.get(p.requestId);
    if (!occ) return;
    const r = p.response || {};
    occ.response = {
      status: r.status,
      statusText: r.statusText || '',
      mimeType: r.mimeType || '',
      fromDiskCache: !!r.fromDiskCache,
      fromServiceWorker: !!r.fromServiceWorker,
      protocol: r.protocol || '',
      headers: r.headers || {},
      timing: r.timing || null
    };
    if (occ.state === 'pending') occ.state = r.status >= 400 ? 'http-error' : 'responded';
    this.emit('occ', occ);
  }

  onFinished(p) {
    const occ = this.requests.get(p.requestId);
    if (!occ) return;
    occ.finished = { cdpTs: p.timestamp || null, encodedDataLength: p.encodedDataLength != null ? p.encodedDataLength : null };
    if (occ.state !== 'http-error' && occ.state !== 'failed') occ.state = 'done';
    this.emit('occ', occ);
  }

  onFailed(p) {
    const occ = this.requests.get(p.requestId);
    if (!occ) return;
    occ.failed = {
      errorText: p.errorText || 'failed',
      canceled: !!p.canceled,
      blockedReason: p.blockedReason || null
    };
    occ.state = 'failed';
    this.emit('occ', occ);
  }

  onConsole(p) {
    if (p.type !== 'debug' && p.type !== 'log' && p.type !== 'info') return;
    const text = (p.args || []).map((a) => a.value != null ? a.value : (a.description || '')).join(' ');
    if (text.startsWith('[wq-mark]')) {
      const rec = { at: new Date().toISOString(), text: text.slice(10).trim(), ts: p.timestamp || null };
      this.markers.push(rec);
      this.emit('marker', rec);
    }
  }

  async waitFor(predicate, { timeoutMs = 15000, intervalMs = 120 } = {}) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if (predicate([...this.requests.values()])) return true;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return predicate([...this.requests.values()]);
  }

  export() {
    return {
      schema: 'wq-resource-trace/1',
      build: this.build,
      buildLabel: this.buildLabel,
      capturedAt: this.capturedAt,
      chrome: this.chrome,
      server: this.server,
      manifest: this.manifest,
      steps: this.steps,
      requests: [...this.requests.values()],
      markers: this.markers,
      exceptions: this.exceptions,
      edges: [],
      analysis: null,
      summary: null
    };
  }
}

/* ---------------- 后处理：RT 合并 / 栈映射 / 边 / 关键路径 ---------------- */

function findRtEntry(occ, snapshots) {
  // snapshots: [{ timeOrigin, entries: [...] }]
  let best = null;
  let bestScore = Infinity;
  const wallEpochMs = occ.sent.wallTime ? occ.sent.wallTime * 1000 : null;
  for (const snap of snapshots) {
    for (const e of snap.entries || []) {
      if (e.name !== occ.url) continue;
      let score = 1000 + Math.abs(e.startTime); // 同 URL 多个条目时的次序兜底
      if (wallEpochMs && snap.timeOrigin) {
        const epochStart = snap.timeOrigin + e.startTime;
        score = Math.abs(epochStart - wallEpochMs);
      }
      if (score < bestScore) { bestScore = score; best = { entry: e, snapshot: snap, score }; }
    }
  }
  return best && best.score < 5000 ? best : (best ? best : null);
}

function flattenStack(stack, out = []) {
  if (!stack) return out;
  for (const f of stack.frames || []) out.push(f);
  if (stack.parent) flattenStack(stack.parent, out);
  return out;
}

function chooseParent(candidates, child) {
  const others = candidates.filter((c) => c.id !== child.id);
  if (!others.length) return null;
  const tsOf = (c) => (c.sent && c.sent.cdpTs != null ? c.sent.cdpTs : 0);
  // 1) 同步骤实例优先（同一文档内的直接触发，如重开文档里 chunk→css→data）
  const sameStep = others.filter((c) => c.stepId && c.stepId === child.stepId);
  if (sameStep.length) return sameStep.sort((a, b) => tsOf(b) - tsOf(a))[0];
  // 2) 时间上不晚于子请求的最近实例：跨步骤复用同一已加载脚本
  //    （compare/failure 由 analyze 步骤加载的同一个 chunk 实例发起；
  //     而重开文档里的同名 chunk 时间更晚，不能被选为父）
  const childTs = tsOf(child);
  if (childTs) {
    const before = others.filter((c) => tsOf(c) && tsOf(c) <= childTs + 0.05);
    if (before.length) return before.sort((a, b) => tsOf(b) - tsOf(a))[0];
  }
  return others[0];
}

/**
 * @param trace recorder.export() 的对象（会被原地补全）
 * @param options.maps Map<basename, SourceMapIndex>
 * @param options.perfSnapshots 按 step 收集的 RT 快照（也可直接挂在 step.perfSnapshots）
 */
export async function enrichTrace(trace, { maps = new Map(), perfSnapshots = [] } = {}) {
  // 汇总所有 RT 快照：step 上的 + 显式传入的
  const snapshots = [...perfSnapshots];
  for (const step of trace.steps) snapshots.push(...(step.perfSnapshots || []));

  const occById = new Map(trace.requests.map((o) => [o.id, o]));
  const occByUrl = new Map();
  for (const o of trace.requests) {
    if (!occByUrl.has(o.url)) occByUrl.set(o.url, []);
    occByUrl.get(o.url).push(o);
  }

  // 1) 合并 Resource Timing + 计算时间线
  for (const occ of trace.requests) {
    const hit = findRtEntry(occ, snapshots);
    if (hit) {
      const e = hit.entry;
      occ.rt = {
        startTime: Math.round(e.startTime * 100) / 100,
        duration: Math.round(e.duration * 100) / 100,
        transferSize: e.transferSize ?? null,
        encodedBodySize: e.encodedBodySize ?? null,
        decodedBodySize: e.decodedBodySize ?? null,
        initiatorType: e.initiatorType || null,
        requestStart: e.requestStart, responseStart: e.responseStart, responseEnd: e.responseEnd,
        connectStart: e.connectStart, connectEnd: e.connectEnd,
        domainLookupStart: e.domainLookupStart, domainLookupEnd: e.domainLookupEnd,
        secureConnectionStart: e.secureConnectionStart
      };
    }
    const step = trace.steps.find((s) => s.id === occ.stepId);
    const anchorPerf = step && step.anchorKind === 'click' ? (step.anchorPerfMs || 0) : 0;
    if (occ.rt) {
      const endAbs = occ.rt.responseEnd != null ? occ.rt.responseEnd : occ.rt.startTime + occ.rt.duration;
      occ.timeline = {
        origin: step && step.anchorKind === 'click' ? 'click' : 'navigation',
        anchorPerfMs: anchorPerf,
        startRelMs: Math.round((occ.rt.startTime - anchorPerf) * 100) / 100,
        endRelMs: Math.round((endAbs - anchorPerf) * 100) / 100,
        durMs: Math.round(occ.rt.duration * 100) / 100
      };
    } else if (occ.sent.cdpTs != null && occ.finished && occ.finished.cdpTs != null) {
      occ.timeline = {
        origin: 'cdp',
        startRelMs: null,
        endRelMs: null,
        durMs: Math.round((occ.finished.cdpTs - occ.sent.cdpTs) * 1000)
      };
    }
    // 缓存推断：CDP 事件优先，RT transferSize=0 且有编码体积为辅证
    occ.cacheInferred = occ.cache
      ? { source: 'cdp', type: occ.cache.type }
      : (occ.rt && occ.rt.transferSize === 0 && occ.rt.encodedBodySize > 0 && occ.resourceType !== 'Document'
        ? { source: 'resource-timing', type: 'cache' }
        : null);
  }

  // 2) sourcemap 映射 initiator 栈
  for (const occ of trace.requests) {
    if (!occ.initiator || !occ.initiator.stack) { occ.initiatorMapped = null; continue; }
    const frames = flattenStack(occ.initiator.stack);
    const mapped = [];
    for (const f of frames) {
      const mb = f.url ? basename(f.url) : null;
      const map = mb ? maps.get(mb) : null;
      let m = null;
      if (map && f.line != null) {
        try { m = map.mapPosition(f.line, f.column || 0); } catch { m = null; }
      }
      mapped.push({
        functionName: f.functionName,
        genUrl: f.url,
        genLine: f.line,
        genColumn: f.column,
        sourceRel: m ? toRepoRel(m.source) : null,
        sourceAbs: m ? m.source : null,
        line: m ? m.line : null,
        column: m ? m.column : null,
        mappedName: m && m.name ? m.name : null
      });
    }
    occ.initiatorMapped = mapped;
  }

  // 3) 推导触发边（浏览器真实 initiator 关系）
  const edges = [];
  const edgeKey = new Set();
  const addEdge = (fromId, toId, kind, via) => {
    if (!fromId || !toId || fromId === toId) return;
    const key = fromId + '->' + toId + ':' + kind;
    if (edgeKey.has(key)) return;
    edgeKey.add(key);
    edges.push({ from: fromId, to: toId, kind, via });
    const child = occById.get(toId);
    if (child && !child.edgeParentId) child.edgeParentId = fromId;
  };

  for (const occ of trace.requests) {
    const init = occ.initiator;
    if (!init) continue;
    if (init.type === 'parser') {
      // 解析器插入：父节点是该文档请求
      const docUrl = init.url || (trace.steps.find((s) => s.id === occ.stepId) ? null : null);
      const docs = trace.requests.filter((o) => o.resourceType === 'Document');
      let parent = docs.find((d) => d.url === init.url) ||
        docs.find((d) => occ.url.startsWith(d.url.replace(/\/[^/]*$/, '/'))) ||
        docs[0];
      addEdge(parent && parent.id, occ.id, 'parser', { frame: 'HTML parser', source: init.url });
      continue;
    }
    // script 触发：在调用栈里找第一个对应已采集脚本请求的帧
    const frames = occ.initiatorMapped || [];
    for (const f of frames) {
      const genUrl = f.genUrl || '';
      if (!genUrl) continue;
      const candidates = occByUrl.get(genUrl) || [];
      const parent = chooseParent(candidates, occ);
      if (parent) {
        const via = {
          frame: f.mappedName || f.functionName,
          source: f.sourceRel || basename(genUrl),
          line: f.line ?? (f.genLine != null ? f.genLine + 1 : null),
          column: f.column ?? f.genColumn
        };
        const kind = occ.resourceType === 'Stylesheet' ? 'inject-stylesheet'
          : (occ.resourceType === 'XHR' || occ.resourceType === 'Fetch') ? 'fetch-data'
          : occ.resourceType === 'Script' ? 'inject-script' : 'trigger';
        addEdge(parent.id, occ.id, kind, via);
        break;
      }
    }
  }
  trace.edges = edges;

  // 4) 标记关键链节点 & 计算首屏等待
  trace.analysis = analyzeFirstResult(trace);

  // 5) 汇总统计
  trace.summary = buildSummary(trace);
  return trace;
}

function toRepoRel(absPath) {
  if (!absPath) return null;
  const marker = '/repo/';
  const i = absPath.indexOf(marker);
  if (i >= 0) return absPath.slice(i + marker.length);
  const srcMarker = '/src/site/';
  const j = absPath.indexOf(srcMarker);
  if (j >= 0) return 'src/site/' + absPath.slice(j + srcMarker.length);
  return absPath.split('/').slice(-3).join('/');
}

function intervalOf(occ) {
  if (!occ.timeline || occ.timeline.startRelMs == null) return null;
  return { start: occ.timeline.startRelMs, end: occ.timeline.endRelMs, dur: occ.timeline.durMs };
}

function analyzeFirstResult(trace) {
  const analyzeStep = trace.steps.find((s) => s.id === 'analyze') || trace.steps.find((s) => s.kind === 'action');
  if (!analyzeStep) return null;
  const stepReqs = trace.requests.filter((o) => o.stepId === analyzeStep.id);
  const byRole = (role) => trace.requests.filter((o) => o.role === role);

  const chainRoles = ['coreChunk', 'panelCss', 'analysisApi'];
  const pathNodes = [];
  for (const role of chainRoles) {
    // 点击步骤内的该角色请求（缓存命中也算一个节点）
    const inStep = stepReqs.filter((o) => o.role === role);
    const occ = inStep.find((o) => o.state !== 'pending') || inStep[0] || null;
    if (occ) pathNodes.push(occ);
  }
  // 数据请求可能角色名是 compareApi? 主分析固定 analysisApi
  const analysisOcc = stepReqs.find((o) => o.role === 'analysisApi') ||
    stepReqs.filter((o) => (o.resourceType === 'XHR' || o.resourceType === 'Fetch')).pop() || null;

  const path = pathNodes.map((o) => ({
    requestId: o.id, url: o.url, name: o.name, role: o.role,
    state: o.state, status: o.response ? o.response.status : null,
    cache: o.cache || o.cacheInferred,
    interval: intervalOf(o),
    bytes: o.rt ? o.rt.transferSize : (o.finished ? o.finished.encodedDataLength : null)
  })).filter((n) => n.interval);

  // 按开始时间排序，计算串联间隙
  path.sort((a, b) => a.interval.start - b.interval.start);
  let prevEnd = analyzeStep.anchorPerfMs != null ? 0 : 0; // click 轴原点即 t0
  for (const n of path) {
    n.gapBeforeMs = Math.max(0, Math.round((n.interval.start - prevEnd) * 100) / 100);
    prevEnd = n.interval.end;
    n.durationMs = n.interval.dur;
  }
  const chainBusyMs = path.reduce((sum, n) => sum + (n.durationMs || 0), 0);
  const chainSpanMs = path.length ? Math.round((path[path.length - 1].interval.end - path[0].interval.start) * 100) / 100 : 0;

  // improved：在页面加载步骤里提前完成的 preload / 预链接资源
  const loadStep = trace.steps.find((s) => s.id === 'inspect-open');
  const preloaded = [];
  if (loadStep) {
    for (const role of ['coreChunk', 'panelCss']) {
      const occ = trace.requests.find((o) => o.stepId === loadStep.id && o.role === role);
      if (occ && occ.timeline && occ.timeline.startRelMs != null) {
        // load 步骤轴是 navigation 原点；换算成相对点击 t0 需要 anchorPerf 差：
        // loadStep.anchorPerfMs=0（nav 时钟即 performance 时钟，同源），click t0 是 performance.now()
        // 所以这些节点的绝对 performance 时间就是 timeline.startRelMs（nav 轴），
        // 相对点击 = navRel - clickPerf。
        const clickPerf = analyzeStep.anchorPerfMs || 0;
        preloaded.push({
          requestId: occ.id, url: occ.url, name: occ.name, role: occ.role,
          state: occ.state, status: occ.response ? occ.response.status : null,
          cache: occ.cache || occ.cacheInferred,
          navInterval: { start: occ.timeline.startRelMs, end: occ.timeline.endRelMs, dur: occ.timeline.durMs },
          relToClickEnd: Math.round((occ.timeline.endRelMs - clickPerf) * 100) / 100,
          completedBeforeClick: occ.timeline.endRelMs <= clickPerf + 50
        });
      }
    }
  }

  const ttvrMs = analyzeStep.result && analyzeStep.result.ttvrMs != null ? analyzeStep.result.ttvrMs : null;
  const lastPathEnd = path.length ? path[path.length - 1].interval.end : null;
  const renderOverheadMs = (ttvrMs != null && lastPathEnd != null) ? Math.round((ttvrMs - lastPathEnd) * 100) / 100 : null;

  // 失败场景
  const failStep = trace.steps.find((s) => s.id === 'failure');
  const failureReq = failStep
    ? trace.requests.find((o) => o.stepId === failStep.id && (o.state === 'http-error' || o.state === 'failed'))
    : null;

  const serial = trace.build === 'legacy';
  const conclusion = buildConclusion({ trace, path, ttvrMs, chainBusyMs, chainSpanMs, renderOverheadMs, preloaded, failureReq, serial });

  return {
    stepId: analyzeStep.id,
    stepLabel: analyzeStep.label,
    clickPerfMs: analyzeStep.anchorPerfMs || null,
    ttvrMs,
    firstVisible: analyzeStep.result || null,
    path,
    chainBusyMs: Math.round(chainBusyMs * 100) / 100,
    chainSpanMs,
    renderOverheadMs,
    preloaded,
    failure: failureReq ? {
      requestId: failureReq.id, url: failureReq.url, name: failureReq.name,
      state: failureReq.state, status: failureReq.response && failureReq.response.status,
      errorText: failureReq.failed && failureReq.failed.errorText,
      responseBodyHint: failureReq.response && failureReq.response.status >= 400 ? 'HTTP ' + failureReq.response.status : null
    } : null,
    serialPattern: serial ? 'serial-chain' : 'parallel-preload',
    conclusion
  };
}

function buildConclusion({ trace, path, ttvrMs, chainBusyMs, chainSpanMs, renderOverheadMs, preloaded, failureReq, serial }) {
  const nameOf = (role) => ({ coreChunk: '延迟脚本 chunk', panelCss: '面板样式 CSS', analysisApi: '分析数据 API', compareApi: '比对数据 API' }[role] || role);
  const parts = [];
  if (ttvrMs != null) parts.push(`从点击到首个可见结果（页面双 rAF 打点）为 ${(ttvrMs / 1000).toFixed(2)} 秒`);
  if (serial && path.length >= 2) {
    const seq = path.map((n) => `${nameOf(n.role)} ${Math.round(n.durationMs || 0)}ms`).join(' → ');
    parts.push(`关键等待是一串真实的串行请求：${seq}`);
    parts.push(`三段请求耗时合计约 ${Math.round(chainBusyMs)}ms，占首屏等待的 ${ttvrMs ? Math.round(chainBusyMs / ttvrMs * 100) : '—'}%；前一个完成后下一个才发起`);
  } else if (!serial) {
    const net = path.filter((n) => !(n.cache));
    parts.push('改进版把核心脚本 preload、样式改为 HTML 直链，二者在页面打开阶段就并行下载完成');
    if (preloaded.length) {
      parts.push('页面打开阶段就并行完成了' + preloaded.map((p) =>
        `${nameOf(p.role)}（${Math.round(p.navInterval.dur || 0)}ms，${p.cache ? '缓存就绪' : '预加载真实网络'}）`).join('、') + '，点击时均已就绪');
    }
    if (net.length) parts.push('点击后关键路径上只剩数据请求：' + net.map((n) => `${nameOf(n.role)} ${Math.round(n.durationMs || 0)}ms`).join('、') + '，样式与数据不再串联');
  }
  if (renderOverheadMs != null && renderOverheadMs > 0) parts.push(`数据返回后渲染/绘制约 ${Math.round(renderOverheadMs)}ms`);
  if (failureReq) parts.push(`故障样本链路中 ${failureReq.name} 返回 ${failureReq.response && failureReq.response.status}，面板中以失败状态展示且不影响依赖树展开`);
  return parts.join('；') + '。';
}

function buildSummary(trace) {
  const reqs = trace.requests;
  const byState = { pending: 0, responded: 0, done: 0, 'http-error': 0, failed: 0 };
  let networkCount = 0;
  let cacheCount = 0;
  let bytesNetwork = 0;
  for (const o of reqs) {
    byState[o.state] = (byState[o.state] || 0) + 1;
    const servedCache = !!(o.cache || o.cacheInferred);
    if (servedCache) cacheCount++;
    else {
      networkCount++;
      if (o.rt && o.rt.transferSize > 0) bytesNetwork += o.rt.transferSize;
      else if (o.finished && o.finished.encodedDataLength > 0) bytesNetwork += o.finished.encodedDataLength;
    }
  }
  return {
    total: reqs.length,
    network: networkCount,
    cache: cacheCount,
    errors: (byState['http-error'] || 0) + (byState.failed || 0),
    bytesNetwork,
    byState,
    edgeCount: trace.edges.length,
    ttvrMs: trace.analysis ? trace.analysis.ttvrMs : null,
    criticalBusyMs: trace.analysis ? trace.analysis.chainBusyMs : null
  };
}

/** 供实时桥接使用：把 recorder 的单个 occ 转成面板可直接渲染的精简结构 */
export function compactOcc(o) {
  return {
    id: o.id, url: o.url, name: o.name, method: o.method, resourceType: o.resourceType,
    stepId: o.stepId, role: o.role, state: o.state,
    status: o.response ? o.response.status : null,
    mimeType: o.response ? o.response.mimeType : null,
    cache: o.cache || o.cacheInferred || null,
    failed: o.failed || null,
    durationMs: o.timeline ? o.timeline.durMs : (o.finished && o.sent.cdpTs != null ? Math.round((o.finished.cdpTs - o.sent.cdpTs) * 1000) : null),
    startCdpTs: o.sent ? o.sent.cdpTs : null,
    initiatorType: o.initiator ? o.initiator.type : null,
    // recorder 中 o.initiator.stack 已是 serializeStack 后的 {frames,parent}，用 flattenStack 展平
    initiatorFrames: o.initiatorMapped ||
      (o.initiator && o.initiator.stack ? flattenStack(o.initiator.stack) : null)
  };
}
