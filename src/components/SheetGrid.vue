<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Addr } from '../engine/types'
import { addrName, colName } from '../engine/address'
import { cellDisplay } from '../engine/format'
import type { useWorkbook } from '../state/workbook'

const props = defineProps<{ wb: ReturnType<typeof useWorkbook> }>()
const wb = props.wb

const gridEl = ref<HTMLDivElement | null>(null)

const rows = Array.from({ length: 26 }, (_, i) => i + 1)
const cols = Array.from({ length: 12 }, (_, i) => i + 1)

function cellOf(r: number, c: number) {
  return wb.sheet.value.get(addrName({ r, c }))
}

function isInSelection(r: number, c: number): boolean {
  const s = wb.selection.value
  return r >= s.r1 && r <= s.r2 && c >= s.c1 && c <= s.c2
}

function isCursor(r: number, c: number): boolean {
  return wb.cursor.value.r === r && wb.cursor.value.c === c
}

function isSelectionCorner(r: number, c: number): boolean {
  return wb.selection.value.r2 === r && wb.selection.value.c2 === c
}

function isHoverTarget(r: number, c: number): boolean {
  return wb.hoverTargetKey.value === addrName({ r, c })
}

function inHighlight(r: number, c: number): boolean {
  const h = wb.refHighlight.value
  if (!h) return false
  const k = addrName({ r, c })
  return h.cells.has(k) || h.rangeCells.has(k)
}

function isFillSource(r: number, c: number): boolean {
  const p = wb.preview.value
  if (!p) return false
  return (
    r >= p.plan.sourceRect.r1 &&
    r <= p.plan.sourceRect.r2 &&
    c >= p.plan.sourceRect.c1 &&
    c <= p.plan.sourceRect.c2
  )
}

function fillTargetClass(r: number, c: number): string {
  const p = wb.preview.value
  if (!p) return ''
  const t = p.plan.targets.find((x) => x.addr.r === r && x.addr.c === c)
  if (!t) return ''
  if (t.offSheet) return 'fill-off'
  if (t.overwrite) return 'fill-overwrite'
  if (t.emptySource) return 'fill-clear'
  if (t.copySource) return 'fill-copy'
  if (t.emptyRefs.length) return 'fill-emptyref'
  return 'fill-ok'
}

function fillBadge(r: number, c: number): string {
  const p = wb.preview.value
  if (!p) return ''
  const t = p.plan.targets.find((x) => x.addr.r === r && x.addr.c === c)
  if (!t) return ''
  return p.sim.display.get(t.key) ?? ''
}

function cycleClass(r: number, c: number): string {
  const k = addrName({ r, c })
  if (wb.cycleCells.value.has(k)) return 'cycle'
  if (wb.blockedCells.value.has(k)) return 'blocked'
  return ''
}

function onCellClick(r: number, c: number, shift: boolean): void {
  focusGrid()
  if (wb.fill.active) return
  const a = { r, c }
  wb.setCursor(a, shift)
  if (wb.editing.value && wb.editing.value.key !== addrName(a)) wb.commitEdit()
}

function onCellDblClick(r: number, c: number): void {
  if (wb.fill.active) return
  wb.setCursor({ r, c })
  wb.startEdit()
}

function onCellMouseDown(r: number, c: number, ev: MouseEvent): void {
  focusGrid()
  if (wb.fill.active) return
  if (wb.editing.value) return
  if (ev.shiftKey) {
    wb.setCursor({ r, c }, true)
    return
  }
  const wasEditing = !!wb.editing.value
  if (r === wb.cursor.value.r && c === wb.cursor.value.c) return
  wb.setCursor({ r, c })
  if (wasEditing) wb.commitEdit()
}

function onCellEnter(r: number, c: number): void {
  if (wb.fill.active) wb.updateFillHover({ r, c })
}

function focusGrid(): void {
  gridEl.value?.focus({ preventScroll: true })
}

watch(
  () => wb.editing.value?.key,
  async (key) => {
    if (!key) return
    await nextTick()
    const el = document.querySelector<HTMLInputElement>('#sheet-editor')
    el?.focus()
    if (!wb.editing.value?.draft) el?.select()
  },
)

const editorValue = ref('')
watch(
  () => wb.editing.value?.key,
  (key) => {
    if (key) editorValue.value = wb.editing.value?.draft ?? ''
  },
  { immediate: true },
)
watch(
  () => wb.editing.value?.draft,
  (d) => {
    if (d !== undefined) editorValue.value = d
  },
)

function onEditorInput(ev: Event): void {
  const v = (ev.target as HTMLInputElement).value
  editorValue.value = v
  if (wb.editing.value) wb.editing.value.draft = v
}

function onEditorKey(ev: KeyboardEvent): void {
  if (ev.key === 'Enter') {
    ev.preventDefault()
    wb.commitEdit(ev.shiftKey ? 'up' : 'down')
    focusGrid()
  } else if (ev.key === 'Escape') {
    ev.preventDefault()
    wb.cancelEdit()
    focusGrid()
  } else if (ev.key === 'Tab') {
    ev.preventDefault()
    wb.commitEdit(ev.shiftKey ? 'left' : 'right')
    focusGrid()
  } else if (ev.key === 'ArrowDown' && !ev.shiftKey) {
    ev.preventDefault()
    wb.commitEdit('down')
    focusGrid()
  }
  ev.stopPropagation()
}

const editingHere = computed(() => wb.editing.value?.key)

function rawOf(r: number, c: number): string {
  return wb.sheet.value.get(addrName({ r, c }))?.raw ?? ''
}

function displayOf(r: number, c: number): string {
  return cellDisplay(cellOf(r, c))
}

function inRangeCell(r: number, c: number): boolean {
  return wb.refHighlight.value?.rangeCells.has(addrName({ r, c })) ?? false
}

function isCursorCornerOfRange(r: number, c: number): boolean {
  const h = wb.refHighlight.value
  if (!h) return false
  return h.ranges.some(
    (x) =>
      (x.rect.r1 === r && x.rect.c1 === c) || (x.rect.r2 === r && x.rect.c2 === c),
  )
}

function onGripMouseDown(ev: MouseEvent): void {
  ev.preventDefault()
  ev.stopPropagation()
  focusGrid()
  wb.beginMouseFill()
  const start = wb.cursor.value
  const move = (e: MouseEvent) => {
    const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
    const cell = el?.closest<HTMLElement>('[data-addr]')
    if (!cell) return
    const m = /([A-Z]+)([0-9]+)/.exec(cell.dataset.addr ?? '')
    if (!m) return
    let col = 0
    for (const ch of m[1]) col = col * 26 + ch.charCodeAt(0) - 64
    const a: Addr = { r: Number(m[2]), c: col }
    if (a.r !== start.r || a.c !== start.c) {
      wb.fill.dragging = true
      wb.updateFillHover(a)
    }
  }
  const up = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    wb.endMouseFill()
    focusGrid()
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}

function onKeydown(ev: KeyboardEvent): void {
  if (wb.editing.value) return
  const key = ev.key
  const mod = ev.metaKey || ev.ctrlKey
  if (mod && (key === 'z' || key === 'Z')) {
    ev.preventDefault()
    if (ev.shiftKey) wb.redo()
    else wb.undo()
    return
  }
  if (mod && (key === 'y' || key === 'Y')) {
    ev.preventDefault()
    wb.redo()
    return
  }
  if (mod) return

  if (wb.fill.active) {
    handleFillKeys(ev, key)
    return
  }

  switch (key) {
    case 'ArrowUp':
      ev.preventDefault()
      wb.moveCursor(-1, 0, ev.shiftKey)
      return
    case 'ArrowDown':
      ev.preventDefault()
      wb.moveCursor(1, 0, ev.shiftKey)
      return
    case 'ArrowLeft':
      ev.preventDefault()
      wb.moveCursor(0, -1, ev.shiftKey)
      return
    case 'ArrowRight':
      ev.preventDefault()
      wb.moveCursor(0, 1, ev.shiftKey)
      return
    case 'Tab':
      ev.preventDefault()
      wb.moveCursor(0, ev.shiftKey ? -1 : 1)
      return
    case 'Enter':
      ev.preventDefault()
      wb.beginKeyboardFill(ev.shiftKey ? 'up' : 'down')
      return
    case 'Delete':
    case 'Backspace':
      ev.preventDefault()
      wb.clearSelection()
      return
    case 'F2':
      ev.preventDefault()
      wb.startEdit()
      return
    case 'Escape':
      ev.preventDefault()
      wb.cancelFill()
      return
    default:
      break
  }
  if (key.length === 1 || mod) {
    if (key === '=' || /[0-9\-+*/()a-zA-Z$]/.test(key)) {
      ev.preventDefault()
      wb.startEdit(key)
    }
  }
}

function handleFillKeys(ev: KeyboardEvent, key: string): void {
  if (key === 'Enter') {
    ev.preventDefault()
    wb.applyFillNow()
    focusGrid()
    return
  }
  if (key === 'Escape') {
    ev.preventDefault()
    wb.cancelFill()
    focusGrid()
    return
  }
  const grow = !ev.shiftKey
  switch (key) {
    case 'ArrowRight':
      ev.preventDefault()
      wb.adjustFill('right', grow)
      return
    case 'ArrowLeft':
      ev.preventDefault()
      wb.adjustFill('left', grow)
      return
    case 'ArrowDown':
      ev.preventDefault()
      wb.adjustFill('down', grow)
      return
    case 'ArrowUp':
      ev.preventDefault()
      wb.adjustFill('up', grow)
      return
    default:
      break
  }
}

</script>

<template>
  <div class="sheet-wrap">
    <div class="sheet-scroll">
      <div
        ref="gridEl"
        class="sheet"
        tabindex="0"
        role="grid"
        aria-label="公式练习纸"
        @keydown="onKeydown"
      >
        <div class="corner" aria-hidden="true"></div>
        <div v-for="c in cols" :key="'h' + c" class="col-head" :class="{ 'col-active': wb.cursor.value.c === c }">
          {{ colName(c) }}
        </div>
        <template v-for="r in rows" :key="'r' + r">
          <div class="row-head" :class="{ 'row-active': wb.cursor.value.r === r }">{{ r }}</div>
          <div
            v-for="c in cols"
            :key="r + ':' + c"
            class="cell"
            :class="[
              { selected: isInSelection(r, c), cursor: isCursor(r, c) },
              { 'hl-source': inHighlight(r, c) && !inRangeCell(r, c), 'hl-range': inRangeCell(r, c) },
              cycleClass(r, c),
              fillTargetClass(r, c),
              isFillSource(r, c) ? 'fill-source' : '',
              isCursorCornerOfRange(r, c) ? 'range-corner' : '',
              isHoverTarget(r, c) ? 'hover-target' : '',
            ]"
            :data-addr="addrName({ r, c })"
            :title="rawOf(r, c) || undefined"
            role="gridcell"
            @mousedown="onCellMouseDown(r, c, $event)"
            @click="onCellClick(r, c, $event.shiftKey)"
            @dblclick="onCellDblClick(r, c)"
            @mouseenter="onCellEnter(r, c)"
          >
            <input
              v-if="editingHere === addrName({ r, c })"
              id="sheet-editor"
              class="cell-editor"
              :value="editorValue"
              @input="onEditorInput"
              @keydown="onEditorKey"
              @blur="wb.commitEdit()"
              spellcheck="false"
            />
            <template v-else>
              <span v-if="wb.showFormulas.value && rawOf(r, c).startsWith('=')" class="formula-text">{{ rawOf(r, c) }}</span>
              <span v-else class="value-text" :class="{ muted: !rawOf(r, c) }">{{ displayOf(r, c) }}</span>
            </template>
            <span v-if="cycleClass(r, c) === 'cycle'" class="cycle-mark" title="环形引用">⟳</span>
            <div
              v-if="fillBadge(r, c)"
              class="fill-badge"
              :class="fillTargetClass(r, c)"
            >
              {{ fillBadge(r, c) }}
            </div>
            <div
              v-if="isSelectionCorner(r, c) && !wb.fill.active"
              class="fill-grip"
              title="拖动填充柄向外填充"
              @mousedown="onGripMouseDown"
            />
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
