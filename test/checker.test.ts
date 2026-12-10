import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scanHtmlFile,
  scanJsSource,
  scanCssSource,
  globToRegExp,
  evaluateTarget,
} from '../tools/check-artifacts.js';

test('JS AST 扫描：识别 eval / new Function / 字符串定时器', () => {
  const bad = `
    function tpl(s){ return new Function('data', s); }
    eval('window.x=1');
    setTimeout("doThing()", 100);
    const clean = (x) => x + 1;
  `;
  const findings = scanJsSource(bad, 'bad.js', []);
  const rules = new Set(findings.map((f) => f.ruleId));
  assert.ok(rules.has('js-function-ctor'), '应检出 new Function');
  assert.ok(rules.has('js-eval-call'), '应检出 eval');
  assert.ok(rules.has('js-timer-string-eval'), '应检出字符串定时器');
  assert.ok(findings.every((f) => f.severity === 'error'));
});

test('JS AST 扫描：合规模块（动态 import 相对 chunk、textContent）零危险求值', () => {
  const clean = `
    import { x } from './data.js';
    export async function load() { const m = await import('./chunk.js'); return m.run(x); }
    const el = document.createElement('div');
    el.textContent = 'hello';
    const t = setTimeout(() => console.log('ok'), 10);
  `;
  const findings = scanJsSource(clean, 'clean.js', []);
  const dangerous = findings.filter((f) => ['js-eval-call', 'js-function-ctor', 'js-timer-string-eval'].includes(f.ruleId));
  assert.equal(dangerous.length, 0, JSON.stringify(dangerous));
});

test('JS 字符串中的未授权 URL 被检出，同源相对引用放行', () => {
  const code = `
    const a = 'https://evil.example.test/collect';
    const b = '/api/csp/report';
    const c = './assets/main.js';
    const img = new Image();
    img.src = 'https://tracker.example.test/p.png';
  `;
  const findings = scanJsSource(code, 'net.js', []);
  const urls = findings.filter((f) => f.ruleId === 'js-unauthorized-url');
  assert.ok(urls.length >= 2, `应至少检出 2 个跨源 URL，实际 ${urls.length}`);
  assert.ok(urls.every((f) => /example\.test/.test(f.evidence ?? '')));

  const allowed = scanJsSource(`const u = 'https://api.authorized.example.com/v1';`, 'ok.js', ['api.authorized.example.com']);
  assert.equal(allowed.filter((f) => f.ruleId === 'js-unauthorized-url').length, 0);
});

test('HTML 扫描：六类内联执行点与未授权引用全部命中', () => {
  const html = `<!doctype html><html><head>
    <style>body{color:red}</style>
    <link rel="stylesheet" href="https://fonts.evil.test/a.css">
    <script src="https://cdn.evil.test/v.js"></script>
  </head><body style="margin:0">
    <button onclick="doBad()">go</button>
    <a href="javascript:alert(1)">x</a>
    <img src="https://img.evil.test/logo.png">
    <script>window.INLINE=1; eval('x');</script>
  </body></html>`;
  const findings = scanHtmlFile(html, 'index.html', []);
  const rules = new Set(findings.map((f) => f.ruleId));
  for (const rule of [
    'html-style-block',
    'html-inline-style-attr',
    'html-inline-event',
    'html-javascript-uri',
    'html-inline-script',
    'html-unauthorized-ref',
    'js-eval-call',
  ]) {
    assert.ok(rules.has(rule), `应检出规则 ${rule}；实际规则集 ${[...rules].join(',')}`);
  }
});

test('HTML 扫描：完全外部化的合规页面零 error', () => {
  const html = `<!doctype html><html><head>
    <link rel="stylesheet" href="./assets/main.css">
    <script type="module" src="./assets/main.js"></script>
  </head><body>
    <button id="b">ok</button>
    <img src="./assets/logo.svg">
  </body></html>`;
  const findings = scanHtmlFile(html, 'index.html', []);
  const errors = findings.filter((f) => f.severity === 'error');
  assert.equal(errors.length, 0, JSON.stringify(errors, null, 2));
});

test('CSS 扫描：url()/ @import 跨源引用命中', () => {
  const css = `@import url('https://fonts.evil.test/x.css');
    .a { background: url(https://cdn.evil.test/b.png); }
    .b { background: url('./local.png'); }`;
  const findings = scanCssSource(css, 'x.css', []);
  assert.equal(findings.filter((f) => f.ruleId === 'css-unauthorized-ref').length, 2);
});

test('globToRegExp 支持 ** 与 *', () => {
  const re = globToRegExp('**/chunks/injection-lab*.js');
  assert.ok(re.test('assets/chunks/injection-lab.js'));
  assert.ok(re.test('assets/chunks/injection-lab-abc123.js'));
  assert.ok(!re.test('assets/chunks/exporter.js'));
});

test('evaluateTarget：干净目标通过；演练 chunk 例外被批准且不阻断', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csp-check-clean-'));
  fs.mkdirSync(path.join(dir, 'assets', 'chunks'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), `<script type="module" src="./assets/main.js"></script>`, 'utf8');
  fs.writeFileSync(path.join(dir, 'assets', 'main.js'), `import('./chunks/exporter.js');`, 'utf8');
  fs.writeFileSync(
    path.join(dir, 'assets', 'chunks', 'injection-lab.js'),
    `export function go(){ eval('x'); return new Function('a'); }`,
    'utf8',
  );

  const clean = evaluateTarget({ name: 'app', root: dir, expectClean: true }, []);
  // 没有例外时演练 chunk 的 eval 会阻断
  assert.equal(clean.pass, false);
  assert.ok(clean.blockingCount >= 2);

  const withException = evaluateTarget(
    {
      name: 'app',
      root: dir,
      expectClean: true,
      exceptions: [
        {
          filePattern: '**/chunks/injection-lab*.js',
          rules: ['js-eval-call', 'js-function-ctor'],
          reason: '受控演练模块',
        },
      ],
    },
    [],
  );
  assert.equal(withException.pass, true, JSON.stringify(withException.findings, null, 2));
  assert.ok(withException.approvedCount >= 2);
  assert.equal(withException.blockingCount, 0);
});

test('evaluateTarget：expect-findings 目标按冲突族覆盖判定', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csp-check-legacy-'));
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    `<style>x{}</style><button onclick="f()">b</button>
     <script>eval('x');</script><img src="https://evil.test/a.png">`,
    'utf8',
  );
  const result = evaluateTarget(
    {
      name: 'legacy',
      root: dir,
      expectClean: false,
      expectRuleGroups: ['inline-script', 'inline-event', 'inline-style', 'dangerous-eval', 'unauthorized-script-ref'],
    },
    [],
    {
      'inline-script': ['html-inline-script'],
      'inline-event': ['html-inline-event'],
      'inline-style': ['html-style-block'],
      'dangerous-eval': ['js-eval-call'],
      'unauthorized-script-ref': ['html-unauthorized-ref'],
    },
  );
  assert.equal(result.pass, true, JSON.stringify(result.coverage));
  assert.deepEqual(result.coverage, {
    'inline-script': true,
    'inline-event': true,
    'inline-style': true,
    'dangerous-eval': true,
    'unauthorized-script-ref': true,
  });
});
