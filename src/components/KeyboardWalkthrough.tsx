import { useState } from 'react';
import { IconOnlyButton, StatusNote, TextButton } from './IconButton';
import { ThemeContext } from '../icons';
import type { SetId, Theme } from '../icons';

/**
 * 键盘走查区：
 * - 文字按钮的操作名来自可见文本
 * - 纯图标按钮的操作名只来自 aria-label
 * - 状态说明用 role=status + aria-live，变化时读屏自动播报
 * 用 Tab 依次走一遍即可听到全部必要操作名。
 */
export function KeyboardWalkthrough({ setId }: { setId: SetId }) {
  const [status, setStatus] = useState<{ text: string; tone: 'info' | 'success' | 'warning' }>({
    text: '就绪。用 Tab 键依次聚焦下面的控件，读屏会读出每个操作的名字。',
    tone: 'info',
  });

  return (
    <section className="walkthrough" aria-labelledby="walk-heading">
      <h3 id="walk-heading">键盘 / 读屏走查</h3>

      <div className="walk-row">
        <TextButton setId={setId} iconName="gift" onClick={() => setStatus({ text: '已保存修改', tone: 'success' })}>
          保存
        </TextButton>
        <TextButton setId={setId} iconName="badge" onClick={() => setStatus({ text: '审核流程已提交', tone: 'info' })}>
          提交审核
        </TextButton>
        <TextButton setId={setId} iconName="home" onClick={() => setStatus({ text: '已返回首页', tone: 'info' })}>
          返回首页
        </TextButton>
      </div>

      <div className="walk-row" role="group" aria-label="纯图标操作组">
        <IconOnlyButton
          setId={setId}
          iconName="bell"
          actionName="查看通知"
          onClick={() => setStatus({ text: '打开了通知列表', tone: 'info' })}
        />
        <IconOnlyButton
          setId={setId}
          iconName="star"
          actionName="收藏此项"
          onClick={() => setStatus({ text: '已加入收藏', tone: 'success' })}
        />
        <IconOnlyButton
          setId={setId}
          iconName="heart"
          actionName="标记为喜欢"
          onClick={() => setStatus({ text: '已标记喜欢', tone: 'success' })}
        />
        <IconOnlyButton
          setId={setId}
          iconName="user"
          actionName="打开账户设置"
          onClick={() => setStatus({ text: '打开账户设置', tone: 'info' })}
        />
      </div>

      <StatusNote setId={setId} iconName="bell" text={status.text} tone={status.tone} />

      <p className="hint-text">
        纯图标按钮没有可见文字，它们的操作名完全由 <code>aria-label</code> 提供；
        装饰性图标本身标记 <code>aria-hidden</code>，不会被重复朗读。
      </p>
    </section>
  );
}

/** 浅色/深色区域容器：给区域内所有图标提供主题默认色 */
export function ThemeRegion({ theme, className, children }: { theme: Theme; className?: string; children: React.ReactNode }) {
  return (
    <ThemeContext.Provider value={theme}>
      <div className={`theme-region theme-${theme} ${className ?? ''}`} data-theme={theme}>
        {children}
      </div>
    </ThemeContext.Provider>
  );
}
