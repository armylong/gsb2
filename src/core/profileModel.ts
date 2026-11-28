/**
 * A convex polygon profile edited by the user. Encodes the "always show a
 * usable model" rule:
 *
 *   beginDrag -> remember the settled outline (the rollback point)
 *   dragTo    -> validate the candidate every move
 *                 valid   : candidate drives a live preview mesh
 *                 invalid : preview stays on the last valid candidate
 *   endDrag   -> valid   : commit the candidate as the settled outline
 *                 invalid : roll back to the outline from before the drag,
 *                           and remember the rejected candidate + issues so
 *                           the UI can point at what was wrong
 *
 * Keeping the rollback point separate from the live preview matters: a drag
 * across the box passes through many *valid* intermediate shapes, so
 * "committed on every valid move" would leave the user with a half-dragged
 * profile when the final release is invalid. Here a rejected release always
 * restores the shape the drag started from.
 *
 * Nothing here touches three.js, so the drag logic is testable in Node.
 */

import type { ProfileIssue, ProfileValidationResult, Vec2 } from '../types';
import { analyzePolygon, validateProfile } from '../geometry/polygon';

export interface ProfileState {
  /** Settled, valid outline: the model to fall back to. */
  committed: Vec2[];
  /** Shape to draw as the model right now (candidate while a valid drag). */
  preview: Vec2[];
  /** Last attempted drag position, kept after a rejected release. */
  candidate: Vec2[];
  dragging: number | null;
  issues: ProfileIssue[];
  rejected: boolean;
}

export class ProfileModel {
  /** Last outline the user settled on (valid). */
  private settled: Vec2[];
  private candidatePoints: Vec2[];
  private dragIndex: number | null = null;
  /** Validation of the current candidate. */
  private validation: ProfileValidationResult;
  /** Validation of the settled outline. */
  private settledValidation: ProfileValidationResult;
  private rejectedState = false;
  private lastWidths: { upperWidth?: number; lowerWidth?: number } = {};
  /** Corner index of the most recent drag, for pointing at issues. */
  private lastDragIndex: number | null = null;

  constructor(points: readonly Vec2[]) {
    const v = validateProfile(points);
    if (!v.ok) throw new Error(`初始轮廓无效：${v.errors.map((e) => e.message).join(' / ')}`);
    this.settled = v.points;
    this.candidatePoints = clone(v.points);
    this.validation = v;
    this.settledValidation = v;
  }

  /** Settled valid outline. */
  get points(): Vec2[] {
    return this.settled;
  }

  get candidate(): Vec2[] {
    return this.candidatePoints;
  }

  /** The outline the 3-D model should be built from right now. */
  get previewPoints(): Vec2[] {
    if (this.dragIndex !== null && this.validation.ok) return this.validation.points;
    return this.settled;
  }

  get state(): ProfileState {
    return {
      committed: this.settled,
      preview: this.previewPoints,
      candidate: this.candidatePoints,
      dragging: this.dragIndex,
      issues: this.validation.ok ? [] : this.pinpointIssues(this.validation.errors),
      rejected: this.rejectedState || (this.dragIndex !== null && !this.validation.ok),
    };
  }

  get validationResult(): ProfileValidationResult {
    return this.validation;
  }

  get settledResult(): ProfileValidationResult {
    return this.settledValidation;
  }

  get isDragging(): boolean {
    return this.dragIndex !== null;
  }

  /** Replace the whole profile (preset load, import). */
  reset(points: readonly Vec2[], widths?: { upperWidth?: number; lowerWidth?: number }): ProfileValidationResult {
    const v = validateProfile(points, widths);
    if (!v.ok) return v;
    this.settled = v.points;
    this.candidatePoints = clone(v.points);
    this.dragIndex = null;
    this.rejectedState = false;
    this.validation = v;
    this.settledValidation = v;
    this.lastWidths = widths ?? {};
    return v;
  }

  beginDrag(index: number, widths?: { upperWidth?: number; lowerWidth?: number }): void {
    if (index < 0 || index >= this.settled.length) return;
    this.dragIndex = index;
    this.lastDragIndex = index;
    this.candidatePoints = clone(this.settled);
    this.rejectedState = false;
    this.lastWidths = widths ?? {};
    this.validation = validateProfile(this.candidatePoints, widths);
  }

  /** Move the dragged corner. Returns the validation of the candidate. */
  dragTo(raw: Vec2, widths?: { upperWidth?: number; lowerWidth?: number }): ProfileValidationResult {
    if (this.dragIndex === null) return this.validation;
    if (widths) this.lastWidths = widths;
    const next = this.candidatePoints.map((p, i) =>
      i === this.dragIndex ? ([raw[0], raw[1]] as Vec2) : p,
    );
    this.candidatePoints = next;
    this.validation = validateProfile(next, this.lastWidths);
    return this.validation;
  }

  /**
   * Pointer released. A valid candidate becomes the settled outline; an
   * invalid one rolls the model back to the pre-drag outline while keeping
   * the rejected candidate and its issues visible.
   */
  endDrag(): ProfileValidationResult {
    const wasDragging = this.dragIndex !== null;
    this.dragIndex = null;
    if (!wasDragging) return this.settledValidation;
    if (this.validation.ok) {
      this.settled = this.validation.points;
      this.settledValidation = this.validation;
      this.candidatePoints = clone(this.settled);
      this.rejectedState = false;
    } else {
      // The model rolls back to `settled` (previewPoints), while the invalid
      // candidate stays stored so the plan view can draw the red outline and
      // the issue markers exactly where the corner was dropped.
      this.rejectedState = true;
    }
    return this.validation;
  }

  /** Drop a rejected candidate and go back to the settled outline. */
  clearRejection(): void {
    this.rejectedState = false;
    this.candidatePoints = clone(this.settled);
    this.validation = validateProfile(this.settled, this.lastWidths);
  }

  /**
   * Attach the dragged corner to issues that have no vertex of their own
   * (whole-polygon checks such as winding or zero area), so every error can be
   * shown next to a specific handle.
   */
  private pinpointIssues(issues: ProfileIssue[]): ProfileIssue[] {
    if (this.lastDragIndex === null) return issues;
    const idx = this.lastDragIndex;
    return issues.map((issue) =>
      issue.points && issue.points.length
        ? issue
        : { ...issue, points: [idx], message: `${issue.message}（拖动的是角点 #${idx}）` },
    );
  }

  /** Corner index of the most recent drag (may refer to the settled shape). */
  get draggedCorner(): number | null {
    return this.lastDragIndex;
  }

  get poly() {
    return analyzePolygon(this.previewPoints);
  }
}

function clone(points: readonly Vec2[]): Vec2[] {
  return points.map((p) => [p[0], p[1]] as Vec2);
}
