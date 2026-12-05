import { useState } from 'react';
import { formatValue, parseInput } from './logic';
import type { NumberInputProps } from './types';

/**
 * 单个手柄对应的数字输入框。
 *
 * 关键行为：输入过程中保留用户键入的「字面内容」（包括 '-'、'.'、'1.' 这类
 * 还没写完的状态），只有在 Enter 或失焦且解析成功时才提交进正式范围；
 * 解析失败或未写完就离开则回退到上一个已提交值。
 */
export function NumberInput({
  thumb,
  label,
  scale,
  committedValue,
  disabled,
  inputId,
  onCommitValue,
}: NumberInputProps) {
  // null 表示未处于编辑态，此时直接展示格式化后的正式值
  const [draft, setDraft] = useState<string | null>(null);

  const display = draft ?? formatValue(committedValue, scale);

  const tryCommit = () => {
    if (draft === null) return;
    const parsed = parseInput(draft);
    if (parsed.ok) {
      onCommitValue(thumb, parsed.value);
    }
    // 无论解析失败、未写完还是成功，离开编辑态后都回到正式值展示
    setDraft(null);
  };

  return (
    <div className="rs-number-field">
      <label className="rs-number-label" htmlFor={inputId}>
        {label}
      </label>
      <input
        className="rs-number-input"
        id={inputId}
        type="text"
        inputMode="decimal"
        // 用 text + inputMode 而不是 type=number：后者会拒绝 '-'、'.' 等中间态
        value={display}
        disabled={disabled}
        role="spinbutton"
        aria-label={label}
        aria-valuenow={committedValue}
        aria-valuemin={scale.min}
        aria-valuemax={scale.max}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={() => {
          // 进入编辑态时以当前正式值为草稿，方便整段改写
          setDraft(formatValue(committedValue, scale));
        }}
        onBlur={tryCommit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            tryCommit();
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            setDraft(null);
            event.currentTarget.blur();
          }
        }}
      />
    </div>
  );
}
