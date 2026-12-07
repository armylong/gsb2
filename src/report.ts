import type { BagRecord, ExitId, Lane, Spec, StepEvent } from './sim/types';

export interface BagSummary {
  tag: number;
  lane: Lane;
  route: ExitId;
  entryQueueSteps: number;
  beltStopSteps: number;
  exitWaitSteps: number;
  beltMoveSteps: number;
  entryStep: number | null;
  departStep: number | null;
  totalSteps: number;
  finished: boolean;
  hadClosureStop: boolean;
  firstStopReason: string | null;
}

export function summarizeBags(record: BagRecord[], frames: StepEvent[][]): BagSummary[] {
  return record
    .map((b) => {
      const events = frames.flat().filter((e) => e.bagId === b.id);
      const closureStop = events.find(
        (e) => e.action === 'stopped' && e.reasonCode === 'exit-closed',
      );
      return {
        tag: b.tag,
        lane: b.lane,
        route: b.route,
        entryQueueSteps: b.entryQueueSteps,
        beltStopSteps: b.beltStopSteps,
        exitWaitSteps: b.exitWaitSteps,
        beltMoveSteps: b.beltMoveSteps,
        entryStep: b.insertedStep,
        departStep: b.departedStep,
        totalSteps: b.totalSteps,
        finished: b.finished,
        hadClosureStop: Boolean(closureStop),
        firstStopReason: closureStop?.reason ?? null,
      };
    })
    .sort((a, b) => a.tag - b.tag);
}

export function makeTagResolver(spec: Spec): (id: string) => number {
  const map = new Map(spec.deliveries.map((d) => [d.id, d.tag]));
  return (id: string) => map.get(id) ?? 0;
}
