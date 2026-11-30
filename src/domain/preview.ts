import type { Program, SceneSnapshot, StepDefinition, StepDraft } from '../domain/types';
import { getStepByIndex } from '../domain/programs';

export interface PreviewScene {
  step: StepDefinition;
  stepIndex: number;
  reveal: { showLegend: boolean; showAnswer: boolean; legend: string };
}

export function makePreview(program: Program, stepIndex: number, draft: StepDraft): PreviewScene {
  return {
    step: getStepByIndex(program, stepIndex),
    stepIndex,
    reveal: { showLegend: draft.showLegend, showAnswer: draft.showAnswer, legend: draft.legend },
  };
}

/** 对比本地草稿和已发布画面，用于提示“有未推送的改动”。 */
export function hasUnpublishedChanges(
  scene: SceneSnapshot | null,
  program: Program,
  stepIndex: number,
  draft: StepDraft,
): boolean {
  if (!scene) return true;
  const step = getStepByIndex(program, stepIndex);
  return (
    scene.stepId !== step.id ||
    scene.showLegend !== draft.showLegend ||
    scene.showAnswer !== draft.showAnswer ||
    (draft.showLegend && scene.legend !== draft.legend)
  );
}
