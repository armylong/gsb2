import { describe, expect, it } from 'vitest';
import {
  MANUAL,
  SHARED_MEASURE_PARAGRAPH,
  SHARED_PARAGRAPH_NODE_IDS,
} from '../src/data/manual';
import { findOccurrences, normalizeQuery } from '../src/lib/text';
import {
  buildHits,
  buildMarkerUrl,
  parseMarkerLink,
  resolveMarker,
  walkRules,
  type MarkerRef,
} from '../src/lib/search';

describe('归一化匹配（空格 / 全半角 / 大小写）', () => {
  it('全角字母数字与半角等价', () => {
    expect(normalizeQuery('Ａ-Ｍ０７')).toBe(normalizeQuery('A-M07'));
    expect(normalizeQuery('ＣＡＬＩＰＥＲ')).toBe('caliper');
    expect(normalizeQuery('Ｍｉｃｒｏｍｅｔｅｒ')).toBe('micrometer');
    expect(normalizeQuery('１２')).toBe('12');
  });

  it('英文大小写不敏感', () => {
    expect(normalizeQuery('Caliper')).toBe('caliper');
    expect(normalizeQuery('CALIPER')).toBe('caliper');
  });

  it('空白被剔除，查询与原文两侧都容忍空格', () => {
    expect(normalizeQuery('精密 测量 工具')).toBe('精密测量工具');
    expect(normalizeQuery('150 mm')).toBe('150mm');
    expect(normalizeQuery('电动工具必须接地')).toBe('电动工具必须接地');
    // 原文「0–150 mm」：dash 折叠 + 空格剔除后能被 150mm 命中
    const occ = findOccurrences('卡尺量程为 0–150 mm', normalizeQuery('150mm'));
    expect(occ).toHaveLength(1);
    expect(occ[0].text).toBe('150 mm');
  });

  it('常见长短横线统一为 ASCII 连字符', () => {
    const occ = findOccurrences('量程 0–150 mm', normalizeQuery('0-150'));
    expect(occ).toHaveLength(1);
    expect(occ[0].text).toBe('0–150');
  });

  it('纯空白查询没有命中', () => {
    expect(buildHits(MANUAL, '   ')).toEqual([]);
    expect(findOccurrences('任意文本', normalizeQuery('  '))).toEqual([]);
  });
});

describe('高亮区间与原文严格对齐', () => {
  const queries = [
    '测量',
    '精密测量工具',
    'caliper',
    'CALIPER',
    'ＣＡＬＩＰＥＲ',
    'A-M07',
    'a-m07',
    'Ａ０７',
    '12',
    '150mm',
    '150 mm',
    '电动工具必须接地',
    '防锈油',
    'YQ-2026-0417',
    'KN95',
    'v2.3',
    '押金',
  ];

  it.each(queries)('查询 %j 的每处命中切片归一化后都等于查询归一化', (q) => {
    const qn = normalizeQuery(q);
    let checked = 0;
    for (const entry of walkRules(MANUAL)) {
      for (const paragraph of entry.node.paragraphs ?? []) {
        for (const m of findOccurrences(paragraph, qn)) {
          expect(normalizeQuery(paragraph.slice(m.start, m.end))).toBe(qn);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('结果摘录的高亮子串就是命中原文', () => {
    const hits = buildHits(MANUAL, '测量');
    expect(hits.length).toBeGreaterThan(10);
    for (const h of hits) {
      expect(h.snippet.slice(h.snippetStart, h.snippetEnd)).toBe(h.matchedText);
      expect(h.paragraphText.slice(h.start, h.end)).toBe(h.matchedText);
    }
  });
});

describe('内置三层折页与共用段落', () => {
  it('文档是严格的三层结构且每条都有正文', () => {
    expect(MANUAL).toHaveLength(3);
    for (const volume of MANUAL) {
      expect(volume.level).toBe(1);
      expect(volume.children?.length).toBeGreaterThan(0);
      for (const section of volume.children ?? []) {
        expect(section.level).toBe(2);
        expect(section.children?.length).toBeGreaterThan(0);
        for (const rule of section.children ?? []) {
          expect(rule.level).toBe(3);
          expect(rule.paragraphs?.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('同一段文字被四条不同折页路径下的说明共用', () => {
    const sharedEntries = walkRules(MANUAL).filter((e) =>
      e.node.paragraphs?.includes(SHARED_MEASURE_PARAGRAPH),
    );
    expect(sharedEntries.map((e) => e.node.id).sort()).toEqual(
      [...SHARED_PARAGRAPH_NODE_IDS].sort(),
    );
    const pathKeys = new Set(sharedEntries.map((e) => e.path.map((n) => n.code).join('.')));
    expect(pathKeys.size).toBe(4);
  });

  it('长词与短词在同一共用段落里都有命中，且每个路径都能找到', () => {
    const longHits = buildHits(MANUAL, '精密测量工具');
    const shortHits = buildHits(MANUAL, '测量');
    const sharedIds = SHARED_PARAGRAPH_NODE_IDS as readonly string[];

    // 只统计逐字共用的那一段本身：每处段落长词 2 次（共 8）、短词「测量」5 次（共 20）
    const longSharedPara = longHits.filter((h) => h.paragraphText === SHARED_MEASURE_PARAGRAPH);
    const shortSharedPara = shortHits.filter((h) => h.paragraphText === SHARED_MEASURE_PARAGRAPH);
    expect(longSharedPara).toHaveLength(8);
    expect(shortSharedPara).toHaveLength(20);

    // 四条共用路径（连同各条自己的引导段）都能搜到这两个词
    const longByNode = longHits.filter((h) => sharedIds.includes(h.nodeId));
    const shortByNode = shortHits.filter((h) => sharedIds.includes(h.nodeId));
    for (const id of sharedIds) {
      expect(longByNode.some((h) => h.nodeId === id)).toBe(true);
      expect(shortByNode.some((h) => h.nodeId === id)).toBe(true);
    }

    // 结果带有完整折页路径与附近原句
    const sample = longSharedPara[0];
    expect(sample.path).toHaveLength(3);
    expect(sample.pathText).toContain('卷');
    expect(sample.pathText).toContain('节');
    expect(sample.pathText).toContain('条');
    expect(sample.snippet).toContain('精密测量工具');
  });

  it('caliper 三种写法在每处共用段落各命中 3 次', () => {
    for (const q of ['caliper', 'CALIPER', 'ＣＡＬＩＰＥＲ']) {
      const hits = buildHits(MANUAL, q).filter(
        (h) => h.paragraphText === SHARED_MEASURE_PARAGRAPH,
      );
      expect(hits).toHaveLength(12);
    }
  });

  it('结果按文档顺序排列，同段多出现各自独立成条', () => {
    const hits = buildHits(MANUAL, '测量');
    for (let i = 1; i < hits.length; i++) {
      const prev = hits[i - 1];
      const cur = hits[i];
      const prevOrder = prev.path.map((n) => n.code).join('.') + `#${prev.paragraphIndex}#${prev.matchOrdinal}`;
      const curOrder = cur.path.map((n) => n.code).join('.') + `#${cur.paragraphIndex}#${cur.matchOrdinal}`;
      expect(curOrder >= prevOrder).toBe(true);
    }
    // 同一段内两个「精密测量工具」是两条不同结果
    const r121Long = buildHits(MANUAL, '精密测量工具').filter((h) => h.nodeId === 'r121');
    expect(r121Long).toHaveLength(2);
    expect(r121Long[0].id).not.toBe(r121Long[1].id);
  });
});

describe('含模拟章节标记的链接', () => {
  it('命中链接生成 → 解析 → 精确还原同一出现位置', () => {
    const hits = buildHits(MANUAL, '测量');
    const hit = hits[7];
    const url = buildMarkerUrl(hit, '测量');
    const ref = parseMarkerLink(url.slice(url.indexOf('#')));
    expect(ref).not.toBeNull();
    expect(ref?.c).toBe(hit.nodeCode);
    expect(ref?.q).toBe('测量');
    const resolution = resolveMarker(ref as MarkerRef, MANUAL, buildHits(MANUAL, ref!.q));
    expect(resolution.kind).toBe('hit');
    if (resolution.kind === 'hit') {
      expect(resolution.hit.id).toBe(hit.id);
      expect(resolution.hit.paragraphText).toBe(hit.paragraphText);
    }
  });

  it('中文查询链接往返不丢字', () => {
    const hits = buildHits(MANUAL, 'A-M07');
    expect(hits.length).toBeGreaterThan(0);
    const url = buildMarkerUrl(hits[0], 'A-M07');
    const ref = parseMarkerLink(url.slice(url.indexOf('#')));
    expect(ref?.q).toBe('A-M07');
    expect(ref?.c).toBe(hits[0].nodeCode);
  });

  it('不存在的章节标记退回第一条可读章节', () => {
    const ref: MarkerRef = { c: '9.9.9', q: '测量', p: 0, m: 0, fp: 'x' };
    const res = resolveMarker(ref, MANUAL, buildHits(MANUAL, '测量'));
    expect(res.kind).toBe('chapter');
    if (res.kind === 'chapter') {
      expect(res.reason).toBe('missing');
      expect(res.chapter.code).toBe('1.1.1');
      expect(res.path.map((n) => n.id)).toEqual(['v1', 's11', 'r111']);
    }
  });

  it('标记只指向节时退回该节', () => {
    const ref: MarkerRef = { c: '1.2', q: '测量', p: 0, m: 0, fp: '' };
    const res = resolveMarker(ref, MANUAL, buildHits(MANUAL, '测量'));
    expect(res.kind).toBe('chapter');
    if (res.kind === 'chapter') {
      expect(res.reason).toBe('not-rule');
      expect(res.chapter.id).toBe('s12');
    }
  });

  it('章节存在但指纹过期 / 序号越界时退回该可读章节', () => {
    const hits = buildHits(MANUAL, '测量');
    const hit = hits[0];

    const staleFp: MarkerRef = {
      c: hit.nodeCode,
      q: '测量',
      p: hit.paragraphIndex,
      m: hit.matchOrdinal,
      fp: 'not-the-real-fingerprint',
    };
    const r1 = resolveMarker(staleFp, MANUAL, hits);
    expect(r1.kind).toBe('chapter');
    if (r1.kind === 'chapter') expect(r1.reason).toBe('expired-hit');

    const outOfRange: MarkerRef = { c: '1.2.1', q: '测量', p: 99, m: 0, fp: '' };
    const r2 = resolveMarker(outOfRange, MANUAL, buildHits(MANUAL, '测量'));
    expect(r2.kind).toBe('chapter');
    if (r2.kind === 'chapter') {
      expect(r2.reason).toBe('expired-hit');
      expect(r2.chapter.id).toBe('r121');
    }
  });

  it('没有 hash 或缺少 c 参数时返回 null（按普通页面打开）', () => {
    expect(parseMarkerLink('')).toBeNull();
    expect(parseMarkerLink('#/other')).toBeNull();
    expect(parseMarkerLink('#/hit?q=测量')).toBeNull();
  });
});
