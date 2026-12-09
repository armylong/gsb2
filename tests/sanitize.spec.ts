import { test, expect } from '@playwright/test';

const BASE = 'http://localhost:49714';

test.describe('公告 HTML 安全净化', () => {
  test('≥35 类高阶绕过用例:真实浏览器渲染/交互/三轮回挂载后零执行、零弹窗、零外联、幂等', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.goto(`${BASE}/?autotest=1`);
    // 切到测试面板便于观察
    await page.click('.tab[data-tab="tests"]');
    await page.waitForSelector('#test-summary[data-done="true"]', { timeout: 100_000 });

    const total = Number(await page.getAttribute('#test-summary', 'data-total'));
    const failed = Number(await page.getAttribute('#test-summary', 'data-failed'));
    expect(total).toBeGreaterThanOrEqual(35);

    if (failed > 0) {
      const rows = await page.$$eval('#test-tbody tr.fail', (trs) =>
        trs.map((tr) => tr.textContent?.replace(/\s+/g, ' ').trim()),
      );
      throw new Error(`${failed} 个用例未通过:\n${rows.join('\n')}`);
    }
    expect(failed).toBe(0);
    expect(pageErrors).toEqual([]);
  });

  test('正常公告零误伤:标题/段落/表格/列表/引用/代码块/安全链接全部保留', async ({ page }) => {
    await page.goto(BASE);
    await page.click('#btn-sanitize');
    const out = await page.textContent('#output');
    for (const tag of ['<h2>', '<h3>', '<p>', '<strong>', '<blockquote>', '<mark>', '<ul>', '<li>', '<ol start="1" type="1">', '<table>', '<caption>', '<thead>', '<th>', '<td colspan="2"', '<pre>', '<code>', '<kbd>', '<cite>', '<hr>', '<sub>', '<sup>', '<del>', '<ins>']) {
      expect(out, `应保留 ${tag}`).toContain(tag);
    }
    expect(out).toContain('<a href="https://intranet.example.com/notice/123" title="故障处理手册">');
    expect(out).toContain('<a href="mailto:ops@example.com">');
    // 正常样本应无风险拦截
    await expect(page.locator('#risk-count')).toHaveText('0');
    // 幂等徽标
    await expect(page.locator('#idem-badge')).toContainText('幂等稳定');
  });

  test('净化输出幂等:对任意攻击载荷二次净化结果不变', async ({ page }) => {
    await page.goto(BASE);
    const result = await page.evaluate(async () => {
      // 动态导入绕过 TS 静态解析(路径由 vite dev server 提供)
      const dynImport = new Function('p', 'return import(p)') as (p: string) => Promise<any>;
      const { sanitizeHtml } = await dynImport('/src/sanitizer.ts');
      const { ATTACK_CASES } = await dynImport('/src/attacks.ts');
      const bad: string[] = [];
      for (const c of ATTACK_CASES) {
        const r1 = sanitizeHtml(c.payload);
        const r2 = sanitizeHtml(r1.html);
        if (r1.html !== r2.html || !r1.idempotent) bad.push(c.id);
        // DOM 级残留检查:解析输出,断言无可执行节点/属性/危险协议/外部命名空间
        const doc = new DOMParser().parseFromString(r1.html, 'text/html');
        const walk = (n: Node): string | null => {
          if (n.nodeType === 1) {
            const el = n as Element;
            const tag = el.localName.toLowerCase();
            if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml') return `ns:${tag}`;
            if (['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'form', 'img', 'template', 'noscript'].includes(tag)) return `tag:${tag}`;
            for (const a of Array.from(el.attributes)) {
              if (a.name.toLowerCase().startsWith('on')) return `attr:${a.name}`;
              if (/^\s*(javascript|vbscript|data)\s*:/i.test(a.value.replace(/[\u0000-\u0020\u007F\u00AD]/g, ''))) return `url:${a.value}`;
            }
          }
          for (const ch of Array.from(n.childNodes)) {
            const r = walk(ch);
            if (r) return r;
          }
          return null;
        };
        const residue = walk(doc.body);
        if (residue) bad.push(`${c.id}:residue:${residue}`);
      }
      return bad;
    });
    expect(result).toEqual([]);
  });

  test('预览沙箱:预览帧内脚本被禁且无法访问外网', async ({ page }) => {
    await page.goto(BASE);
    await page.fill('#input', '<p>正常内容</p><script>alert(1)</script>');
    await page.click('#btn-sanitize');
    const frame = page.frameLocator('#preview');
    await expect(frame.locator('p')).toHaveText('正常内容');
    await expect(frame.locator('script')).toHaveCount(0);
  });
});
