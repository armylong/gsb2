import { it } from 'vitest';
import { sanitizeCss } from '../src/skin/sanitizer';
it('dbg', () => {
  for (const css of [`} } .card { color: red; }`, `} .card { color: red; }`]) {
    const r = sanitizeCss(css);
    console.log(JSON.stringify({css, rules:r.rules.map(x=>x.selector), findings: r.findings.map(f=>[f.category, f.detail])}));
  }
});
