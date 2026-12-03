import {
  imageById,
  imageUrl,
  ruleMedia,
  setById,
  sizesFor,
  type CandidateSet,
  type Rule,
} from './model';

export type FallbackMode = 'baseline' | 'default';

export interface PreviewDocConfig {
  revision: number;
  round: number;
  sets: CandidateSet[];
  rules: Rule[];
  baseSetId: string;
  defaultImageId: string;
  fallbackMode: FallbackMode;
  columnPct: number;
  frameRatio: number;
  frameLabel: string;
}

export interface PreviewReport {
  type: 'lab-report';
  revision: number;
  round: number;
  paneId: string;
  innerWidth: number;
  innerHeight: number;
  dpr: number;
  slotWidth: number;
  slotHeight: number;
  renderedWidth: number;
  currentSrc: string;
  imageId: string | null;
  naturalWidth: number;
  naturalHeight: number;
  fileWidth: number | null;
  fileHeight: number | null;
  realWidth: number | null;
  realHeight: number | null;
  chosen: {
    kind: 'rule' | 'baseline' | 'default';
    ruleId: string | null;
    ruleLabel: string;
    setId: string | null;
    candidateWidth: number | null;
  };
  matchedRules: { id: string; label: string; media: string }[];
  sourceOrder: { id: string; label: string; media: string; matches: boolean }[];
  fallbackLabel: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeScriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, '');
}

function srcsetFor(set: CandidateSet, round: number): string {
  return set.candidates
    .map((candidate) => {
      const asset = imageById(candidate.imageId);
      if (!asset) return '';
      return `${imageUrl(asset, round)} ${candidate.width}w`;
    })
    .filter(Boolean)
    .join(', ');
}

export function buildPreviewHtml(cfg: PreviewDocConfig, paneId: string): string {
  const baseSet = setById(cfg.sets, cfg.baseSetId);
  const defaultAsset = imageById(cfg.defaultImageId);

  const sourceNodes = cfg.rules
    .filter((rule) => rule.enabled)
    .map((rule) => {
      const set = setById(cfg.sets, rule.setId);
      if (!set) return '';
      const media = ruleMedia(rule);
      return `<source
        data-rule-id="${escapeHtml(rule.id)}"
        data-rule-label="${escapeHtml(rule.label)}"
        data-set-id="${escapeHtml(set.id)}"
        media="${escapeHtml(media)}"
        sizes="${sizesFor(cfg.columnPct)}"
        srcset="${escapeHtml(srcsetFor(set, cfg.round))}">`;
    })
    .join('\n');

  const baseSrcset =
    cfg.fallbackMode === 'baseline' && baseSet
      ? `srcset="${escapeHtml(srcsetFor(baseSet, cfg.round))}" sizes="${sizesFor(cfg.columnPct)}"`
      : '';
  const imgSrc = defaultAsset ? imageUrl(defaultAsset, cfg.round) : '';

  const payload = {
    paneId,
    origin: typeof window !== 'undefined' ? window.location.origin : '',
    revision: cfg.revision,
    round: cfg.round,
    columnPct: cfg.columnPct,
    sizes: sizesFor(cfg.columnPct),
    sets: cfg.sets.map((set) => ({
      id: set.id,
      label: set.label,
      ratio: set.ratio,
      candidates: set.candidates.map((candidate) => {
        const asset = imageById(candidate.imageId);
        return {
          key: candidate.key,
          width: Number(candidate.width),
          imageId: candidate.imageId,
          url: asset ? imageUrl(asset, cfg.round) : null,
        };
      }),
    })),
    rules: cfg.rules
      .filter((rule) => rule.enabled)
      .map((rule) => ({
        id: rule.id,
        label: rule.label,
        media: ruleMedia(rule),
        setId: rule.setId,
        mode: rule.mode,
        min: rule.min,
        max: rule.max,
      })),
    baseSetId: cfg.baseSetId,
    defaultImageId: cfg.defaultImageId,
    fallbackMode: cfg.fallbackMode,
    frameRatio: cfg.frameRatio,
    frameLabel: cfg.frameLabel,
  };

  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>preview</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; }
  body {
    background:
      linear-gradient(0deg, rgba(255,255,255,.025) 1px, transparent 1px) 0 0 / 100% 24px,
      linear-gradient(90deg, rgba(255,255,255,.025) 1px, transparent 1px) 0 0 / 24px 100%,
      #0a0d11;
    font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
    color: #cbd5e1;
    display: flex;
    align-items: center;
  }
  .stage {
    width: 100%;
    height: 100%;
    padding: 18px;
    display: flex;
    justify-content: center;
    align-items: center;
    min-height: 0;
  }
  .slot {
    width: var(--column, 100%);
    height: 100%;
    position: relative;
    border-radius: 6px;
    overflow: hidden;
    box-shadow: 0 0 0 1px rgba(148,163,184,.35), 0 18px 40px rgba(0,0,0,.5);
    background: #06080b;
  }
  .slot picture { display: block; width: 100%; height: 100%; }
  /* Contain, not cover: every generated image carries its id + pixel size,
     so the whole picture must stay visible at any frame ratio. */
  .slot img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .crop-guide {
    position: absolute; inset: 10px;
    border: 1px dashed rgba(226,232,240,.22);
    border-radius: 3px;
    pointer-events: none;
  }
  .hud {
    position: absolute; left: 10px; top: 10px; right: 10px;
    display: flex; flex-wrap: wrap; gap: 6px; align-items: center;
    pointer-events: none;
  }
  .chip {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 4px 8px; border-radius: 4px;
    background: rgba(8,12,16,.82);
    border: 1px solid rgba(148,163,184,.4);
    font-size: 11px; line-height: 1.4; color: #e2e8f0;
    backdrop-filter: blur(4px);
  }
  .chip .dot { width: 7px; height: 7px; border-radius: 50%; background: #22d3ee; }
  .chip.rule { border-color: rgba(34,211,238,.55); }
  .chip.rule .dot { background: #22d3ee; }
  .chip.base { border-color: rgba(196,181,253,.55); }
  .chip.base .dot { background: #c4b5fd; }
  .chip.default { border-color: rgba(148,163,184,.55); }
  .chip.default .dot { background: #94a3b8; }
  .chip.meta { color: #94a3b8; }
  .badge-id {
    position: absolute; right: 10px; bottom: 10px;
    padding: 6px 10px; border-radius: 4px;
    background: rgba(8,12,16,.85);
    border: 1px solid rgba(34,211,238,.5);
    font-size: 18px; font-weight: 700; letter-spacing: .04em; color: #67e8f9;
    pointer-events: none;
  }
  .frame-note {
    position: absolute; left: 10px; bottom: 10px;
    padding: 3px 7px; border-radius: 4px;
    background: rgba(8,12,16,.75);
    font-size: 10px; color: #94a3b8; pointer-events: none;
  }
</style>
</head>
<body>
<div class="stage">
  <div class="slot" id="slot" style="--column:${cfg.columnPct}%">
    <picture>
${sourceNodes}
      <img id="target" alt="" ${baseSrcset} src="${escapeHtml(imgSrc)}" sizes="${sizesFor(cfg.columnPct)}">
    </picture>
    <div class="crop-guide"></div>
    <div class="hud" id="hud"></div>
    <div class="badge-id" id="badge">·</div>
    <div class="frame-note" id="frameNote"></div>
  </div>
</div>
<script id="lab-config" type="application/json">${escapeScriptJson(payload)}</script>
<script>
(function () {
  var CFG = JSON.parse(document.getElementById('lab-config').textContent);
  var img = document.getElementById('target');
  var slot = document.getElementById('slot');
  var hud = document.getElementById('hud');
  var badge = document.getElementById('badge');
  var frameNote = document.getElementById('frameNote');

  frameNote.textContent = '画面 ' + CFG.frameLabel + ' · 占栏 ' + CFG.columnPct + '%';

  // srcdoc frames have an opaque base URL, so always resolve against the
  // host origin carried in the config payload.
  function urlKey(u) {
    try {
      var parsed = new URL(u, CFG.origin || (document.baseURI.indexOf('http') === 0 ? document.baseURI : undefined));
      return parsed.pathname + parsed.search;
    } catch (e) {
      var raw = String(u);
      var scheme = raw.indexOf('://');
      if (scheme === -1) return raw;
      var slash = raw.indexOf('/', scheme + 3);
      return slash === -1 ? raw : raw.slice(slash);
    }
  }

  function allCandidates() {
    var rows = [];
    CFG.sets.forEach(function (set) {
      set.candidates.forEach(function (c) {
        if (c.url) rows.push({ set: set, cand: c, key: urlKey(c.url), url: c.url });
      });
    });
    return rows;
  }

  function sourceEntries() {
    return Array.prototype.slice.call(document.querySelectorAll('source')).map(function (node, index) {
      var rule = CFG.rules[index];
      var set = null;
      for (var i = 0; i < CFG.sets.length; i++) {
        if (CFG.sets[i].id === node.getAttribute('data-set-id')) set = CFG.sets[i];
      }
      var matches = false;
      try { matches = window.matchMedia(node.getAttribute('media')).matches; } catch (e) {}
      return { node: node, rule: rule, set: set, matches: matches };
    });
  }

  function selectedNode() {
    var src = img.currentSrc || img.src;
    if (!src) return null;
    var key = urlKey(src);
    var entries = sourceEntries();
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (!entry.set) continue;
      for (var j = 0; j < entry.set.candidates.length; j++) {
        var cand = entry.set.candidates[j];
        if (cand.url && urlKey(cand.url) === key) {
          return { kind: 'rule', entry: entry, cand: cand, set: entry.set };
        }
      }
    }
    var baseSet = null;
    for (var b = 0; b < CFG.sets.length; b++) {
      if (CFG.sets[b].id === CFG.baseSetId) baseSet = CFG.sets[b];
    }
    if (baseSet) {
      for (var k = 0; k < baseSet.candidates.length; k++) {
        var bc = baseSet.candidates[k];
        if (bc.url && urlKey(bc.url) === key) {
          return { kind: 'baseline', entry: null, cand: bc, set: baseSet };
        }
      }
    }
    return { kind: 'default', entry: null, cand: null, set: null };
  }

  function renderHud(report) {
    var chipClass = report.chosen.kind === 'rule' ? 'rule' : report.chosen.kind === 'baseline' ? 'base' : 'default';
    var kindName = report.chosen.kind === 'rule' ? '裁图规则' : report.chosen.kind === 'baseline' ? '无规则命中 · 基准组' : '兜底默认图';
    hud.innerHTML = '';
    var chipKind = document.createElement('span');
    chipKind.className = 'chip ' + chipClass;
    chipKind.innerHTML = '<span class="dot"></span>' + kindName;
    hud.appendChild(chipKind);
    if (report.chosen.kind === 'rule') {
      var chipRule = document.createElement('span');
      chipRule.className = 'chip';
      chipRule.textContent = report.chosen.ruleLabel;
      hud.appendChild(chipRule);
      if (report.matchedRules.length > 1) {
        var extra = document.createElement('span');
        extra.className = 'chip meta';
        extra.textContent = '同时命中 ' + report.matchedRules.length + ' 条 · 先命中者生效';
        hud.appendChild(extra);
      }
    }
    var meta = document.createElement('span');
    meta.className = 'chip meta';
    meta.textContent = report.innerWidth + 'px 布局 · 占栏 ' + Math.round(report.slotWidth) + 'px · DPR ' + report.dpr.toFixed(2);
    hud.appendChild(meta);
    badge.textContent = report.imageId || '?';
  }

  function measure() {
    if (!img.complete || !img.naturalWidth) {
      return;
    }
    var entries = sourceEntries();
    var matched = [];
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].matches) {
        matched.push({ id: entries[i].rule.id, label: entries[i].rule.label, media: entries[i].node.getAttribute('media') });
      }
    }
    var chosen = selectedNode();
    var slotRect = slot.getBoundingClientRect();
    var imgRect = img.getBoundingClientRect();
    var ruleLabel = '';
    var ruleId = null;
    var setId = null;
    var candWidth = null;
    var fileWidth = null;
    var fileHeight = null;
    if (chosen.cand) {
      var declared = chosen.cand.width;
      if (declared && img.naturalWidth) {
        fileWidth = declared;
        fileHeight = Math.round((declared * img.naturalHeight) / img.naturalWidth);
      }
    }
    if (chosen.kind === 'rule' && chosen.entry) {
      ruleId = chosen.entry.rule.id;
      ruleLabel = chosen.entry.rule.label;
      setId = chosen.set.id;
      candWidth = chosen.cand.width;
    } else if (chosen.kind === 'baseline') {
      setId = chosen.set.id;
      candWidth = chosen.cand.width;
    }
    var report = {
      type: 'lab-report',
      paneId: CFG.paneId,
      revision: CFG.revision,
      round: CFG.round,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
      slotWidth: slotRect.width,
      slotHeight: slotRect.height,
      renderedWidth: imgRect.width,
      currentSrc: img.currentSrc || img.src,
      imageId: null,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      fileWidth: fileWidth,
      fileHeight: fileHeight,
      // True file pixel size: the chosen candidate's w descriptor plus the
      // natural aspect ratio (naturalWidth itself is density-corrected).
      realWidth: chosen.cand ? chosen.cand.width : fileWidth,
      realHeight:
        chosen.cand && img.naturalWidth
          ? Math.round((chosen.cand.width * img.naturalHeight) / img.naturalWidth)
          : fileHeight,
      chosen: {
        kind: chosen.kind,
        ruleId: ruleId,
        ruleLabel: chosen.kind === 'rule' ? ruleLabel : '',
        setId: setId,
        candidateWidth: candWidth
      },
      matchedRules: matched,
      sourceOrder: entries.map(function (entry) {
        return {
          id: entry.rule ? entry.rule.id : '',
          label: entry.rule ? entry.rule.label : '',
          media: entry.node.getAttribute('media'),
          matches: entry.matches
        };
      }),
      fallbackLabel: CFG.fallbackMode === 'baseline' ? '基准组 ' + CFG.baseSetId : '默认图 ' + CFG.defaultImageId
    };
    if (chosen.cand) {
      report.imageId = chosen.cand.imageId;
    } else {
      var key = urlKey(img.currentSrc || img.src);
      var rows = allCandidates();
      for (var r = 0; r < rows.length; r++) {
        if (rows[r].key === key) {
          report.imageId = rows[r].cand.imageId;
          report.fileWidth = rows[r].cand.width;
          if (rows[r].cand.width && img.naturalWidth) {
            report.fileHeight = Math.round((rows[r].cand.width * img.naturalHeight) / img.naturalWidth);
          }
          break;
        }
      }
      if (!report.imageId) report.imageId = CFG.defaultImageId;
    }
    renderHud(report);
    window.parent.postMessage(report, '*');
  }

  var pending = null;
  function scheduleMeasure() {
    if (pending) clearTimeout(pending);
    pending = setTimeout(measure, 60);
  }

  window.addEventListener('resize', scheduleMeasure);
  // Re-measure once the viewport (and therefore matchMedia) has settled.
  setTimeout(scheduleMeasure, 120);
  setTimeout(scheduleMeasure, 700);
  img.addEventListener('load', scheduleMeasure);
  if (img.complete) scheduleMeasure();

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.type !== 'lab-layout') return;
    if (typeof data.columnPct === 'number') {
      slot.style.setProperty('--column', data.columnPct + '%');
      img.setAttribute('sizes', data.sizes);
      var sources = document.querySelectorAll('source');
      for (var i = 0; i < sources.length; i++) sources[i].setAttribute('sizes', data.sizes);
      frameNote.textContent = '画面 ' + CFG.frameLabel + ' · 占栏 ' + data.columnPct + '%';
    }
    scheduleMeasure();
    setTimeout(scheduleMeasure, 250);
  });
})();
</script>
</body>
</html>`;
}

