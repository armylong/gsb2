import { describe, expect, it } from 'vitest';
import { buildSampleDoc, DEFAULT_SETTINGS } from '../sampleData';
import { buildExportHtml } from './exporter';

describe('buildExportHtml 导出', () => {
  it('内嵌三套预览尺寸与共用排版设置', () => {
    const html = buildExportHtml({
      doc: buildSampleDoc(),
      settings: DEFAULT_SETTINGS,
      selectedParagraphId: null,
    });
    expect(html).toContain(`${DEFAULT_SETTINGS.sizes.landscape.width}px`);
    expect(html).toContain(`${DEFAULT_SETTINGS.sizes.portrait.width}px`);
    expect(html).toContain(`${DEFAULT_SETTINGS.sizes.phone.width}px`);
    expect(html).toContain(`${DEFAULT_SETTINGS.fontSize}px`);
    expect(html).toContain('横屏');
    expect(html).toContain('竖屏');
    expect(html).toContain('手机宽度');
  });

  it('包含两种语言方向与脚注编号', () => {
    const html = buildExportHtml({
      doc: buildSampleDoc(),
      settings: DEFAULT_SETTINGS,
      selectedParagraphId: null,
    });
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('dir="ltr"');
    expect(html).toContain('class="nowrap"');
    expect(html).toContain('class="breakword"');
    expect(html).toContain('<sup class="fnref">1</sup>');
  });

  it('修改尺寸后导出同步更新', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.sizes.phone.width = 240;
    settings.sizes.phone.height = 320;
    const html = buildExportHtml({
      doc: buildSampleDoc(),
      settings,
      selectedParagraphId: null,
    });
    expect(html).toContain('240px');
    expect(html).toContain('320px');
  });
});
