import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import App from './App';

describe('App 冒烟', () => {
  it('默认界面能渲染出两侧谱面与样例', () => {
    const html = renderToString(<App />);
    expect(html).toContain('移调对谱');
    expect(html).toContain('原谱(实际音高)');
    expect(html).toContain('分谱(降B单簧管记谱)');
    // 第 2 段分谱调号同音异名切换按钮(E 大调 → F# ↔ Gb)
    expect(html).toContain('切换写法');
    // 降E萨克斯越界提示在切换乐器后出现,默认乐器下末小节 A5 不越界
    expect(html).not.toContain('超出 降B单簧管 音域');
  });
});
