import type { Project } from './types';
import { createSampleProject } from './sample';

const STORAGE_KEY = 'paper-exposure-sheet:project:v1';

/** 保存整张草案（含 lastFrame：最近编辑到哪帧） */
export function saveProject(project: Project): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
  } catch {
    // 隐私模式或配额超限时静默失败，不阻塞编辑
  }
}

/** 重新打开时恢复最近一次编辑；没有存档则给内置草案 */
export function loadProject(): Project {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createSampleProject();
    const parsed = JSON.parse(raw) as Project;
    if (!parsed.tracks || !parsed.segments) return createSampleProject();
    return parsed;
  } catch {
    return createSampleProject();
  }
}

export function clearSavedProject(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
