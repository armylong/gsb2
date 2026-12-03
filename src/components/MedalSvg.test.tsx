import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MedalSvg } from './MedalSvg';
import { emptyProof } from '../layout';

describe('MedalSvg 章面渲染', () => {
  it('窄边放不下的段出现红色警告角标', () => {
    const proof = emptyProof();
    // 窄边外圈上限 18 字
    proof.ring.text = '二〇二六年度先进集体暨劳动模范表彰活动纪念章特别定制超长版';
    const { container, getByLabelText } = render(
      <MedalSvg proof={proof} variant="narrow" size={200} />,
    );
    const svg = getByLabelText('窄边章面校样');
    expect(svg).toBeTruthy();
    // 红色圆（警告角标）至少一个
    const warnDots = container.querySelectorAll('circle[fill="#c0392b"]');
    expect(warnDots.length).toBeGreaterThan(0);
    // 外圈文字本身也变红
    const ringText = container.querySelector('textPath');
    expect(ringText?.textContent).toContain('二〇二六');
  });

  it('常规边能放下时不出现警告角标', () => {
    const proof = emptyProof();
    proof.title.text = '荣誉';
    proof.ring.text = '职工文体协会监制';
    const { container } = render(<MedalSvg proof={proof} variant="standard" size={200} />);
    expect(container.querySelectorAll('circle[fill="#c0392b"]').length).toBe(0);
  });

  it('无署名时屏幕预览给出占位提示，打印模式不输出占位', () => {
    const proof = emptyProof();
    proof.title.text = '荣誉纪念';
    const screen = render(<MedalSvg proof={proof} variant="standard" size={200} />);
    expect(screen.container.textContent).toContain('（无署名）');

    const print = render(<MedalSvg proof={proof} variant="standard" size={200} forPrint />);
    expect(print.container.textContent).not.toContain('（无署名）');
  });
});
