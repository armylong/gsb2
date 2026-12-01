import { LANDMARKS, type Landmark } from './landmarks';
import { angularDistance, norm } from './geometry';

/**
 * 带迟滞的界标吸附，保证“贴着界标来回移动不会在两个端点之间乱跳”：
 * - 进入吸附区（距离 <= engageDeg）时锁定到该界标；
 * - 已锁定时必须离开释放区（距离 > releaseDeg，releaseDeg > engageDeg）才脱开；
 * - 一次拖动过程中每个被拖手柄各自维护一个会话状态。
 */
export const SNAP_ENGAGE_DEG = 5;
export const SNAP_RELEASE_DEG = 8;

export interface SnapSession {
  lockedLandmark: number | null;
}

export function createSnapSession(): SnapSession {
  return { lockedLandmark: null };
}

export interface SnapResult {
  angle: number;
  landmark: Landmark | null;
}

function nearestLandmark(angle: number): { landmark: Landmark; dist: number } {
  let best = LANDMARKS[0];
  let bestDist = angularDistance(angle, best.angle);
  for (const lm of LANDMARKS.slice(1)) {
    const dist = angularDistance(angle, lm.angle);
    if (dist < bestDist) {
      best = lm;
      bestDist = dist;
    }
  }
  return { landmark: best, dist: bestDist };
}

/**
 * 根据当前原始角度与既有会话，计算吸附后的角度。
 * @param enabled 吸附总开关（方案级设置，持久化）
 */
export function applySnap(rawAngle: number, enabled: boolean, session: SnapSession): SnapResult {
  const angle = norm(rawAngle);
  if (!enabled) {
    session.lockedLandmark = null;
    return { angle, landmark: null };
  }

  if (session.lockedLandmark !== null) {
    const locked = LANDMARKS.find((lm) => lm.angle === session.lockedLandmark) ?? null;
    if (locked && angularDistance(angle, locked.angle) <= SNAP_RELEASE_DEG) {
      return { angle: locked.angle, landmark: locked };
    }
    session.lockedLandmark = null;
  }

  const { landmark, dist } = nearestLandmark(angle);
  if (dist <= SNAP_ENGAGE_DEG) {
    session.lockedLandmark = landmark.angle;
    return { angle: landmark.angle, landmark };
  }
  return { angle, landmark: null };
}
