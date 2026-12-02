import type { PlacedCell } from '../braille/types';
import { dotsLabel, dotsToUnicodeBraille } from '../braille/mapping';
import { DotGrid } from './DotGrid';

interface InspectorBarProps {
  placed: PlacedCell | null;
  onLocateSource: (p: PlacedCell) => void;
  onClose: () => void;
}

/** 点格反查：明确区分「原文字符」与「程序添加的提示点 / 不支持占位」 */
export function InspectorBar({ placed, onLocateSource, onClose }: InspectorBarProps) {
  if (!placed) {
    return (
      <div className="inspector inspector--idle">
        <span className="inspector-icon">🔍</span>
        <p>
          点击右侧任意点格可反查原文：<b>墨色点格</b>对应原文字符；
          <b className="inspector-amber">琥珀色点格</b>是程序自动添加的提示点（大写点 / 数字号），原文里并不存在。
        </p>
      </div>
    );
  }

  const { cell } = placed;
  const isAdded = cell.added;
  const isUnsupported = cell.kind === 'unsupported';

  return (
    <div className={`inspector inspector--${cell.kind}`} role="status">
      <span className="inspector-dot-preview">
        <DotGrid dots={cell.dots} tone={isAdded ? 'amber' : isUnsupported ? 'muted' : 'ink'} />
      </span>
      <div className="inspector-body">
        <div className="inspector-badges">
          {isAdded ? (
            <span className="prov-badge prov-badge--added">程序添加的提示点</span>
          ) : isUnsupported ? (
            <span className="prov-badge prov-badge--unsupported">不支持字符 · 占位格</span>
          ) : (
            <span className="prov-badge prov-badge--source">原文字符</span>
          )}
          <span className="inspector-coord">
            第 {placed.pageIndex + 1} 页 · 页内第 {placed.lineInPage + 1} 行 · 第 {placed.col + 1} 格
          </span>
        </div>
        <p className="inspector-label">{cell.label}</p>
        {cell.dots.length > 0 && (
          <p className="inspector-dots">
            点号 <code>{dotsLabel(cell.dots)}</code>
            <span className="braille-glyph" aria-hidden="true">
              {dotsToUnicodeBraille(cell.dots)}
            </span>
          </p>
        )}
        {isAdded && cell.modifierOf && (
          <p className="inspector-note">
            该提示点由排版程序自动加在它修饰的内容之前，与「{cell.modifierOf.text}」
            {cell.modifierOf.kind === 'capital' ? '（大写字母）' : '（连续数字串）'}绑定，换行时不会被拆开。
          </p>
        )}
        {isUnsupported && cell.unsupported && <p className="inspector-note inspector-note--bad">{cell.unsupported.reason}</p>}
      </div>
      <div className="inspector-actions">
        <button type="button" className="primary-btn small" onClick={() => onLocateSource(placed)}>
          在原文中定位
        </button>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭反查信息">
          ✕
        </button>
      </div>
    </div>
  );
}
