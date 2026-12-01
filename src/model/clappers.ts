import type { Project } from './types';

export interface ClapperWarning {
  clapperId: string;
  frame: number;
  label: string;
  /** 落在该帧明确留空的轨 */
  emptyTracks: string[];
  /** 帧号超出草案范围 */
  outOfRange: boolean;
}

/**
 * 找出落进「明确留空」范围的拍板。
 * 拍板钉在帧号上，段被推开/覆盖时它不动，于是可能落进留空区——
 * 这种拍板要在时间线上标出来，点击可跳回该帧检查。
 * unassigned（还没排）不算警告，只标出真正的留空段。
 */
export function clapperWarnings(project: Project): ClapperWarning[] {
  const result: ClapperWarning[] = [];
  for (const c of project.clappers) {
    const emptyTracks: string[] = [];
    let outOfRange = false;
    if (c.frame < 0 || c.frame >= project.frameCount) {
      outOfRange = true;
    } else {
      for (const track of project.tracks) {
        const seg = project.segments.find(
          (s) => s.trackId === track.id && s.start <= c.frame && c.frame < s.end,
        );
        if (seg && seg.drawingId === null) emptyTracks.push(track.id);
      }
    }
    if (emptyTracks.length > 0 || outOfRange) {
      result.push({
        clapperId: c.id,
        frame: c.frame,
        label: c.label,
        emptyTracks,
        outOfRange,
      });
    }
  }
  return result.sort((a, b) => a.frame - b.frame);
}
