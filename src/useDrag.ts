import { reactive } from 'vue';
import type { Rotation } from './types';
import { commitDrop, createTrayPlaceholder, removePlaceholder, showToast } from './store';

export interface AppDrag {
  active: boolean;
  kind: 'piece' | 'new';
  pieceId: string;
  typeId: string;
  fromSheetId: string | null;
  /** 屏幕坐标（client） */
  clientX: number;
  clientY: number;
  /** 板坐标系坐标（当前悬停板） */
  boardX: number;
  boardY: number;
  rotation: Rotation;
  hoverSheetId: string | null;
  invalidReason: string | null;
  hintX: number;
  hintY: number;
  /** 指针按下时相对牌子包围盒左上角的偏移（板坐标系） */
  offX: number;
  offY: number;
  /** 是否发生了超过阈值的真实移动（区分点击与拖动） */
  moved: boolean;
  startClientX: number;
  startClientY: number;
}

export const drag = reactive<AppDrag>({
  active: false,
  kind: 'piece',
  pieceId: '',
  typeId: '',
  fromSheetId: null,
  clientX: 0,
  clientY: 0,
  boardX: 0,
  boardY: 0,
  rotation: 0,
  hoverSheetId: null,
  invalidReason: null,
  hintX: 0,
  hintY: 0,
  offX: 0,
  offY: 0,
  moved: false,
  startClientX: 0,
  startClientY: 0,
});

const MOVE_THRESHOLD = 4; // px，超过才视为拖动而非点击

function beginCommon(e: PointerEvent): void {
  drag.moved = false;
  drag.startClientX = e.clientX;
  drag.startClientY = e.clientY;
}

/** 从料堆发起新拖放：先插一块料堆占位牌，保证 id 对应真实 piece */
export function beginNewDrag(typeId: string, e: PointerEvent): void {
  const pieceId = createTrayPlaceholder(typeId);
  beginCommon(e);
  Object.assign(drag, {
    active: true,
    kind: 'new',
    pieceId,
    typeId,
    fromSheetId: null,
    clientX: e.clientX,
    clientY: e.clientY,
    boardX: 0,
    boardY: 0,
    rotation: 0,
    hoverSheetId: null,
    invalidReason: null,
    hintX: e.clientX + 14,
    hintY: e.clientY + 14,
    offX: 0,
    offY: 0,
  });
}

export function beginPieceDrag(
  pieceId: string,
  typeId: string,
  fromSheetId: string | null,
  rotation: Rotation,
  offsetBoardX: number,
  offsetBoardY: number,
  e: PointerEvent,
): void {
  beginCommon(e);
  Object.assign(drag, {
    active: true,
    kind: 'piece',
    pieceId,
    typeId,
    fromSheetId,
    clientX: e.clientX,
    clientY: e.clientY,
    boardX: 0,
    boardY: 0,
    rotation,
    hoverSheetId: null,
    invalidReason: null,
    hintX: e.clientX + 14,
    hintY: e.clientY + 14,
    offX: offsetBoardX,
    offY: offsetBoardY,
  });
}

export function dragOffset(): { x: number; y: number } {
  return { x: drag.offX, y: drag.offY };
}

export function updateDrag(e: PointerEvent): void {
  if (!drag.active) return;
  drag.clientX = e.clientX;
  drag.clientY = e.clientY;
  drag.hintX = e.clientX + 14;
  drag.hintY = e.clientY + 14;
  if (
    !drag.moved &&
    Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) > MOVE_THRESHOLD
  ) {
    drag.moved = true;
  }
}

export function setDragHover(
  sheetId: string | null,
  boardX: number,
  boardY: number,
  invalidReason: string | null,
): void {
  drag.hoverSheetId = sheetId;
  if (sheetId) {
    drag.boardX = boardX;
    drag.boardY = boardY;
  }
  drag.invalidReason = invalidReason;
}

/** 新拖放未落到板上：移除占位牌 */
export function abortNewDrag(): void {
  if (drag.active && drag.kind === 'new') {
    removePlaceholder(drag.pieceId);
  }
  drag.active = false;
  drag.hoverSheetId = null;
  drag.invalidReason = null;
}

/** 放置失败：新拖放回收占位牌；已有牌保留原位。两种情况都提示原因 */
export function handleDropFailure(reason: string): void {
  if (drag.kind === 'new') {
    removePlaceholder(drag.pieceId);
  }
  showToast(`放置失败：${reason}。${drag.kind === 'piece' ? '原位置保留' : '牌子已回收料堆'}`, 'error');
  drag.active = false;
  drag.hoverSheetId = null;
  drag.invalidReason = null;
}

/** 在板上提交（由 App 的全局 pointerup 调用） */
export function commitHoveredDrop(): void {
  const d = { ...drag };
  const result = commitDrop(
    d.pieceId,
    d.hoverSheetId,
    d.boardX,
    d.boardY,
    d.rotation,
    d.kind === 'new',
  );
  if (!result.ok) {
    handleDropFailure(result.reason ?? '未知原因');
  } else {
    drag.active = false;
    drag.hoverSheetId = null;
    drag.invalidReason = null;
  }
}

export function cancelDrag(): void {
  if (drag.kind === 'piece') {
    showToast('已取消拖动，牌子保留在原位置');
  }
  abortNewDrag();
}

export function snap(v: number, step: number, enabled: boolean): number {
  if (!enabled) return Math.round(v * 10) / 10;
  return Math.round(v / step) * step;
}
