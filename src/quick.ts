import { runAction } from './actions';
import { store } from './store';
import type { CommandAction } from './types';

/** 页面上的按钮直接执行动作并给出 Toast 回执（最近执行只在面板里记录）。 */
export async function quickRun(action: CommandAction, title: string): Promise<void> {
  const result = await runAction(action);
  store.addToast(
    result.ok ? 'success' : 'warn',
    title,
    result.detail ? `${result.message}｜${result.detail}` : result.message,
  );
}
