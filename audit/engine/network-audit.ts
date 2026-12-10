/**
 * 网络流量审计：把 CDP 采集到的真实请求/响应（含响应体）转化为发现项。
 * 与静态扫描使用同一套特征分析，确保“静态文件”和“真实浏览器流量”两条证据链结论一致。
 */
import type { Finding, NetworkCapture } from '../types';
import {
  RULE_CATALOG,
  extractMappingDirectives,
  decodeInlineSourceMap,
  scanSecrets,
  findingId,
} from './rules';
import { findingsFromMap } from './static-scan';

function netFinding(
  ruleId: string,
  location: string,
  overrides: Partial<Finding> = {},
): Finding {
  const meta = RULE_CATALOG[ruleId];
  return {
    id: findingId(ruleId, `net:${location}`),
    ruleId,
    category: meta?.category ?? 'network',
    severity: meta?.severity ?? 'high',
    title: overrides.title ?? meta?.title ?? ruleId,
    detail: overrides.detail ?? meta?.description ?? '',
    remediation: meta?.remediation ?? '',
    source: 'network',
    rootCauses: [],
    ...overrides,
  };
}

const HEADER_RULES: Array<{ header: string; ruleId: string; label: string }> = [
  { header: 'sourcemap', ruleId: 'NET_SOURCE_MAP_HEADER', label: 'SourceMap' },
  { header: 'x-sourcemap', ruleId: 'NET_SOURCE_MAP_HEADER', label: 'X-SourceMap' },
  { header: 'source-map', ruleId: 'NET_SOURCE_MAP_HEADER', label: 'Source-Map' },
];

export function auditNetworkCapture(capture: NetworkCapture): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const push = (f: Finding): void => {
    if (seen.has(f.id)) return;
    seen.add(f.id);
    findings.push(f);
  };

  for (const rec of capture.requests) {
    // 1) 响应头隐式映射指向
    for (const h of HEADER_RULES) {
      const value = rec.responseHeaders[h.header];
      if (!value) continue;
      push(
        netFinding('NET_SOURCE_MAP_HEADER', `${rec.url}:${h.header}`, {
          url: rec.url,
          file: rec.url,
          evidence: `${h.label}: ${value} （HTTP ${rec.status ?? '?'}，${rec.mimeType ?? 'unknown'}）`,
          detail: `真实浏览器流量中，JS 响应 ${rec.url} 携带 ${h.label} 响应头，隐式指向映射 ${value}。`,
        }),
      );
    }

    const isMapUrl = /\.map(?:\?|$)/i.test(rec.url);

    // 2) 实际成功拉取的 map 请求
    if (isMapUrl && rec.status !== undefined && rec.status >= 200 && rec.status < 400) {
      push(
        netFinding('NET_MAP_FETCHED', rec.url, {
          url: rec.url,
          file: rec.url,
          evidence: `GET ${rec.url} → HTTP ${rec.status}，${rec.body?.length ?? 0} 字节响应体`,
          detail: '浏览器（审计探针）实际成功请求了 .map 文件，证明源码映射对终端用户网络可达。',
        }),
      );
    }

    // 3) 响应体内容分析
    const body = rec.body;
    if (!body) continue;

    if (isMapUrl || rec.mimeType?.includes('json')) {
      try {
        const mapJson = JSON.parse(body);
        for (const f of findingsFromMap(mapJson, rec.url, 'network', `netmap:${rec.url}`)) {
          // findingsFromMap 生成的 id 是 static 前缀算法；统一加网络来源标记避免与静态项 id 冲突
          push({ ...f, id: `net-${f.id}`, source: 'network', url: rec.url, file: rec.url });
        }
      } catch {
        /* 非 JSON 响应体 */
      }
    }

    if (/\.(js|mjs|css|html?)(\?|$)/i.test(rec.url) || /javascript|text\/css|html/i.test(rec.mimeType ?? '')) {
      // 映射指令
      for (const directive of extractMappingDirectives(body)) {
        const loc = `${rec.url}#${directive.index}`;
        if (directive.isInline) {
          const decoded = decodeInlineSourceMap(directive.target);
          push(
            netFinding('SM_INLINE_DATA_URI', loc, {
              url: rec.url,
              file: rec.url,
              severity: 'critical',
              evidence: `${directive.target.slice(0, 90)}…`,
              detail: '真实浏览器获取的脚本响应体中包含 base64 内联 source map，源码经编码后随脚本下发。',
            }),
          );
          if (decoded) {
            for (const f of findingsFromMap(decoded.map, `${rec.url}#inline`, 'network', `netinline:${rec.url}:${directive.index}`)) {
              push({ ...f, id: `net-${f.id}`, source: 'network', url: rec.url, file: rec.url });
            }
          }
        } else {
          push(
            netFinding('SM_REFERENCE_COMMENT', loc, {
              url: rec.url,
              file: rec.url,
              evidence: directive.raw.slice(0, 180),
              detail: `浏览器收到的脚本中存在 sourceMappingURL 指令：${directive.target}。`,
            }),
          );
        }
      }

      // 密钥
      for (const hit of scanSecrets(body)) {
        push(
          netFinding('SECRET_BUNDLED', `${rec.url}:secret:${hit.value.slice(0, 12)}`, {
            url: rec.url,
            file: rec.url,
            severity: 'critical',
            secretValue: hit.value,
            evidence: `${hit.label}；脱敏值 ${hit.masked}`,
            detail: `真实浏览器网络响应体（${rec.url}）中检出敏感密钥 ${hit.label}，与静态产物扫描结论一致。`,
          }),
        );
      }
    }
  }

  // 4) 汇总性网络泄漏项：只要网络侧出现任何 map/inline/secret 证据，补一条 NET_BODY_LEAK 总览
  const hasBodyLeak = findings.some(
    (f) => f.source === 'network' && ['SM_INLINE_DATA_URI', 'SM_SOURCES_CONTENT', 'SECRET_BUNDLED', 'SM_REFERENCE_COMMENT'].includes(f.ruleId),
  );
  if (hasBodyLeak) {
    push(
      netFinding('NET_BODY_LEAK', 'aggregate', {
        severity: 'critical',
        detail: '真实浏览器流量的响应体中确认存在源码映射或敏感配置泄漏，静态产物与网络流量两条证据链互相印证。',
      }),
    );
  }

  return findings;
}
