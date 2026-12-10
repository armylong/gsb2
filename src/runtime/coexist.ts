/**
 * Multi-document coexistence scenario.
 *
 * Mounts several SVGs from different sources side by side in isolated iframes
 * and reports id/class/keyframe collisions plus any pollution of the host page.
 * The host page itself only ever sees iframe boundaries, so the check is mostly
 * about the sanitizer's namespacing being consistent and self-contained.
 */
import { sanitizeSvg } from '../sanitizer/sanitize';
import { SAFE_SAMPLES } from '../samples';

export interface CoexistResult {
  items: Array<{ name: string; uid: string; ok: boolean; riskCount: number }>;
  collisions: number;
  hostStyleBefore: string;
  hostStyleAfter: string;
  blockedReason?: string;
}

const COLLISION_KEYS = ['id', 'class', 'keyframes'] as const;

function collectNames(svg: string): Record<(typeof COLLISION_KEYS)[number], Set<string>> {
  const names = {
    id: new Set<string>(),
    class: new Set<string>(),
    keyframes: new Set<string>(),
  };
  for (const match of svg.matchAll(/\sid="([^"]+)"/g)) names.id.add(match[1]);
  for (const match of svg.matchAll(/\sclass="([^"]+)"/g)) {
    for (const token of match[1].split(/\s+/)) if (token) names.class.add(token);
  }
  for (const match of svg.matchAll(/@(?:-webkit-)?keyframes\s+([-A-Za-z_][-A-Za-z0-9_]*)/g)) names.keyframes.add(match[1]);
  return names;
}

export async function runCoexistScenario(host: HTMLElement): Promise<CoexistResult> {
  const hostStyleBefore = getComputedStyle(document.body).backgroundColor;
  const grid = document.createElement('div');
  grid.style.display = 'grid';
  grid.style.gridTemplateColumns = 'repeat(2, 1fr)';
  grid.style.gap = '8px';
  grid.style.maxWidth = '720px';
  host.append(grid);

  const results = SAFE_SAMPLES.map((sample, index) => {
    const output = sanitizeSvg(sample.source, { uid: `coexist-${index}-${sample.id}` });
    return { sample, output };
  });

  for (const { sample, output } of results) {
    const cell = document.createElement('div');
    cell.style.border = '1px solid #2a3642';
    cell.style.padding = '6px';
    const frame = document.createElement('iframe');
    frame.width = '100%';
    frame.height = '180';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.src = '/preview.html';
    frame.onload = () => {
      frame.contentWindow?.postMessage({ type: 'render', requestId: sample.id, mode: 'dom', svg: output.svg }, '*');
    };
    cell.append(frame);
    grid.append(cell);
  }

  // Collision check: every id/class/keyframe name must be unique across documents.
  const seen = new Map<string, string>();
  let collisions = 0;
  for (const { sample, output } of results) {
    const names = collectNames(output.svg);
    for (const kind of COLLISION_KEYS) {
      for (const name of names[kind]) {
        const key = `${kind}:${name}`;
        if (seen.has(key)) collisions++;
        else seen.set(key, sample.id);
      }
    }
  }

  const report = document.createElement('div');
  report.id = 'coexist-report';
  report.textContent = `文档: ${results.length} · 冲突: ${collisions} · 宿主样式: ${getComputedStyle(document.body).backgroundColor}`;
  host.append(report);

  return {
    items: results.map(({ sample, output }) => ({
      name: sample.title,
      uid: output.uid,
      ok: output.ok,
      riskCount: output.risks.length,
    })),
    collisions,
    hostStyleBefore,
    hostStyleAfter: getComputedStyle(document.body).backgroundColor,
  };
}
