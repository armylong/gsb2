/** 读取初始运行模式：仅接受精确的 secure / vuln，缺省或任何异常都回落到安全模式 */
import type { Mode } from './types';

export function readInitialMode(search: string = typeof window !== 'undefined' ? window.location.search : ''): Mode {
  try {
    const m = new URLSearchParams(search).get('mode');
    return m === 'vuln' ? 'vuln' : 'secure';
  } catch {
    return 'secure';
  }
}
