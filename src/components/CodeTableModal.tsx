import { useEffect } from 'react';
import { DIGIT_DOTS, LETTER_DOTS, PUNCTUATION, dotsToUnicodeBraille } from '../braille/mapping';
import { DotGrid } from './DotGrid';

interface CodeTableModalProps {
  open: boolean;
  onClose: () => void;
}

function CellSample({ dots, tone = 'ink' }: { dots: number[]; tone?: 'ink' | 'amber' }) {
  return (
    <span className="code-cell">
      <DotGrid dots={dots as never} tone={tone} />
      <span className="code-unicode" aria-hidden="true">
        {dotsToUnicodeBraille(dots as never)}
      </span>
    </span>
  );
}

export function CodeTableModal({ open, onClose }: CodeTableModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const letters = Object.entries(LETTER_DOTS);
  const digits = Object.entries(DIGIT_DOTS);
  const puncts = Object.entries(PUNCTUATION);

  return (
    <div className="modal-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="盲文点码表">
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>英文一级盲文点码表（不缩写）</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭点码表">
            ✕
          </button>
        </header>
        <div className="modal-body">
          <section>
            <h3>提示点（程序自动添加，琥珀色）</h3>
            <div className="code-row">
              <div className="code-item">
                <CellSample dots={[6]} tone="amber" />
                <div>
                  <b>大写提示点</b>
                  <span>dot 6 · ⠠ · 每个大写字母前一个，与字母同行不拆</span>
                </div>
              </div>
              <div className="code-item">
                <CellSample dots={[3, 4, 5, 6]} tone="amber" />
                <div>
                  <b>数字号</b>
                  <span>dots 3456 · ⠼ · 连续数字串前只加一个</span>
                </div>
              </div>
              <div className="code-item">
                <CellSample dots={[]} />
                <div>
                  <b>空格</b>
                  <span>无点空格，占 1 格</span>
                </div>
              </div>
            </div>
          </section>

          <section>
            <h3>字母 a–z</h3>
            <div className="code-grid">
              {letters.map(([ch, dots]) => (
                <div className="code-item code-item--grid" key={ch}>
                  <CellSample dots={dots} />
                  <span className="code-ch">{ch}</span>
                  <span className="code-dots">{dots.join('-')}</span>
                </div>
              ))}
            </div>
            <p className="code-note">大写字母 = 大写提示点 ⠠ + 对应小写字母点形，例如 A = ⠠⠁。</p>
          </section>

          <section>
            <h3>数字 0–9（数字号之后与 a–j 同形）</h3>
            <div className="code-grid">
              {digits.map(([ch, dots]) => (
                <div className="code-item code-item--grid" key={ch}>
                  <CellSample dots={dots} tone="amber" />
                  <span className="code-ch">{ch}</span>
                  <span className="code-dots">{dots.join('-')}</span>
                </div>
              ))}
            </div>
            <p className="code-note">
              例：<code>123</code> 转写为 <span className="braille-glyph braille-glyph--lg">⠼⠁⠃⠉</span>（数字号 + a/b/c 点形）。
            </p>
          </section>

          <section>
            <h3>常用标点（经典 EBAE 单格点形）</h3>
            <div className="code-grid code-grid--punct">
              {puncts.map(([ch, info]) => (
                <div className="code-item code-item--grid" key={ch}>
                  <CellSample dots={info.dots} />
                  <span className="code-ch">{ch === ' ' ? '␠' : ch}</span>
                  <span className="code-dots">
                    {info.name} · {info.dots.join('-')}
                  </span>
                </div>
              ))}
            </div>
            <p className="code-note">
              说明：本工具是逐字符、不使用缩写的教学校样模型；括号在 EBAE 中左右同形（⠶ 2356，靠上下文区分），
              直双引号取开引号点形（⠦ 236，与问号同形）。更复杂的 UEB 多格标点与 Grade 2 缩写不在本期支持范围。
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
