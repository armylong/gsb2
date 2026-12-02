export type Orientation = 0 | 90 | 180 | 270
export type Side = 'top' | 'right' | 'bottom' | 'left'
export type Corner = 'tl' | 'tr' | 'bl' | 'br'
export type Grain = 'none' | 'horizontal' | 'vertical'
export type CutDirection = 'left' | 'right' | 'top' | 'bottom'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Seg {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface Notch {
  corner: Corner
  w: number
  h: number
}

export interface Board {
  id: string
  name: string
  w: number
  h: number
  notches: Notch[]
  holes: Rect[]
  presetKey?: string
  cutNotes?: string[]
  derivedFrom?: {
    boardId: string
    boardName: string
    direction: CutDirection
    thickness: number
  }
}

export interface SignType {
  id: string
  key?: string
  name: string
  w: number
  h: number
  grain: Grain
  color: string
  count: number
}

export interface Placement {
  id: string
  typeId: string
  boardId: string
  x: number
  y: number
  rot: Orientation
}

export type IssueKind = 'outside' | 'notch' | 'hole' | 'overlap' | 'kerf' | 'grain'

export interface Issue {
  kind: IssueKind
  sides: Side[]
  message: string
  segments: Seg[]
  refId?: string
  /** 间隙不足时的实际间距（mm） */
  gap?: number
}

export interface Margins {
  left: number
  top: number
  right: number
  bottom: number
}

export interface Validation {
  valid: boolean
  issues: Issue[]
  segments: Seg[]
  badRects: Rect[]
  margins: Margins
}

export interface PlacementView {
  id: string
  name: string
  rect: Rect
  rot: Orientation
  type: SignType
  boardId: string
  index: number
}

export interface DragPreview {
  placementId: string
  fromBoardId: string
  boardId: string | null
  x: number
  y: number
  w: number
  h: number
  rot: Orientation
  type: SignType
  validation: Validation | null
  moved: boolean
}

export interface CutPreview {
  direction: CutDirection
  thickness: number
  line: { vertical: boolean; at: number }
  offcut: Rect
  remaining: Rect
  crossed: PlacementView[]
  carried: PlacementView[]
  featureConflicts: string[]
  error: string | null
  valid: boolean
}

export interface CutSession {
  boardId: string
  direction: CutDirection
  thickness: number
}

export interface Snapshot {
  boards: Board[]
  types: SignType[]
  placements: Placement[]
  kerf: number
}

export interface ChangeSession {
  id: string
  label: string
  affectedIds: string[]
  snapshot: Snapshot
  /** 修改开始前每块牌的校验签名，用来只标“因这次修改而变坏”的牌 */
  baseline: Record<string, string>
}

export interface DragState {
  placementId: string
  typeId: string
  fromBoardId: string
  boardId: string | null
  x: number
  y: number
  w: number
  h: number
  rot: Orientation
  validation: Validation | null
  grabOffsetX: number
  grabOffsetY: number
  startClientX: number
  startClientY: number
  startX: number
  startY: number
  pointerId: number
  moved: boolean
  pointerClientX: number
  pointerClientY: number
}

export interface ToastMessage {
  id: number
  kind: 'info' | 'success' | 'error'
  text: string
}
