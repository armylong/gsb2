import { test, expect } from '@playwright/test';
import { loadHostileFixtures } from './fixtures';
import { sanitizeSvg } from '../src/sanitizer/sanitize';

/**
 * Property-style checks over every hostile fixture: sanitize the same input
 * several times with different uids and assert the structural invariants
 * hold each time, rather than only once.
 */

const hostile = loadHostileFixtures();

test('对每个恶意样本重复净化五次，输出始终不含可执行结构', () => {
  const banned = [
    /<script/i,
    /\son[a-z]+\s*=/i,
    /javascript\s*:/i,
    /vbscript\s*:/i,
    /<foreignObject/i,
    /<iframe/i,
    /<object/i,
    /<embed/i,
    /<animate/i,
    /<set[\s>]/i,
    /@import/i,
    /@font-face/i,
    /expression\s*\(/i,
    /position\s*:\s*fixed/i,
  ];
  for (const fixture of hostile) {
    for (let round = 0; round < 5; round++) {
      const result = sanitizeSvg(fixture.source, { uid: `r${round}-${fixture.name.replace(/[^a-z0-9]/gi, '')}` });
      if (!result.ok) {
        expect(result.svg).toBe('');
        continue;
      }
      for (const pattern of banned) {
        const match = result.svg.match(pattern);
        expect(match?.[0] ?? null, `${fixture.name} round ${round} 命中 ${pattern}`).toBeNull();
      }
      // Every external URL literal is either a namespace declaration or absent.
      const urls = [...result.svg.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
      for (const url of urls) {
        expect(url.startsWith('#') || url.startsWith('data:image/'), `${fixture.name}: ${url}`).toBe(true);
      }
    }
  }
});

test('同一恶意样本不同 uid 输出在结构上等价（仅命名空间不同）', () => {
  const fixture = hostile.find((entry) => entry.name === '57-two-node-cycle')!;
  const a = sanitizeSvg(fixture.source, { uid: 'aaa' });
  const b = sanitizeSvg(fixture.source, { uid: 'bbb' });
  const normalize = (svg: string, uid: string) =>
    svg
      .replaceAll(uid, 'UID')
      .replace(/<svg[^>]*>/, '<svg>')
      .replace(/<style>[\s\S]*?<\/style>/g, '<style/>');
  expect(normalize(a.svg, 'aaa')).toBe(normalize(b.svg, 'bbb'));
  expect(a.risks.length).toBe(b.risks.length);
});
