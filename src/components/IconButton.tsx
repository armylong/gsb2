import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon } from '../icons';
import type { SetId } from '../icons';

interface TextButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  setId: SetId;
  iconName: string;
  children: ReactNode;
}

/** 普通文字按钮：图标装饰性，操作名由可见文本承担，读屏读「保存」等 */
export function TextButton({ setId, iconName, children, ...rest }: TextButtonProps) {
  return (
    <button type="button" className="btn btn-text" {...rest}>
      <Icon setId={setId} iconName={iconName} size={18} decorative />
      <span>{children}</span>
    </button>
  );
}

interface IconOnlyButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  setId: SetId;
  iconName: string;
  /** 必填：纯图标按钮没有可见文字，操作名只能靠 aria-label 暴露给读屏 */
  actionName: string;
}

/** 只有图标的按钮：aria-label 是键盘/读屏用户唯一能听到的操作名 */
export function IconOnlyButton({ setId, iconName, actionName, ...rest }: IconOnlyButtonProps) {
  return (
    <button type="button" className="btn btn-icon-only" aria-label={actionName} {...rest}>
      <Icon setId={setId} iconName={iconName} size={20} decorative />
    </button>
  );
}

interface StatusNoteProps {
  setId: SetId;
  iconName: string;
  text: string;
  /** tone 只影响容器配色，图标的颜色仍由图标系统决定 */
  tone?: 'info' | 'success' | 'warning';
}

/** 状态说明：role=status 的实时区域，读屏在变化时自动播报操作结果 */
export function StatusNote({ setId, iconName, text, tone = 'info' }: StatusNoteProps) {
  return (
    <div className={`status-note status-${tone}`} role="status" aria-live="polite">
      <Icon setId={setId} iconName={iconName} size={18} decorative />
      <span>{text}</span>
    </div>
  );
}
