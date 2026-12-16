/**
 * The single dispatcher for document changes plus the user-level actions built
 * on it. Pointer, keyboard, pen and accessibility commands all come through
 * here, so every write is stamped with its actor at dispatch.
 */
import * as cmd from '../board/commands.ts'
import { boundsOfMany, fitRect, zoomAt, type Measurer } from '../board/geometry.ts'
import { emptyHistory, record, redo, undo } from '../board/history.ts'
import { HUMAN, emptyBoard, newId, parseBoard, type Board, type Id, type Point } from '../board/types.ts'
import { domMeasurer } from '../render/measure.ts'
import { Saver, exportJson, setMeta, writeBoard } from '../storage/db.ts'
import { getState, notify, setState, type Editing, type Tool } from './store.ts'

export const env: { measurer: Measurer } = { measurer: domMeasurer }
export const hooks = { cancelRun: (_reason: string) => {} }
/** Session-local memory of a text's wording before the human's latest edit (sent as previousSource). */
export const previousSource = new Map<Id, string>()

export const saver = new Saver((save) => {
  const prev = getState().save
  setState({ save })
  if (save === 'failed' && prev !== 'failed') notify({ tone: 'error', text: "Changes aren't saved. Export a copy.", actions: ['export', 'retry'], code: 'SAVE_FAILED', sticky: true })
  if (save === 'conflict' && prev !== 'conflict') notify({ tone: 'error', text: 'This board was changed in another tab. Export a copy or reload.', actions: ['export', 'reload'], code: 'SAVE_FAILED', sticky: true })
  if (save === 'saved' && (prev === 'failed') && getState().notice?.code === 'SAVE_FAILED') notify(null)
})

export function commit(changes: cmd.Change[], meta: Partial<cmd.EditMeta> & { label: string }): cmd.Tx | null {
  const s = getState()
  let res: ReturnType<typeof cmd.applyEdit>
  try {
    res = cmd.applyEdit(s.board, changes, { actorId: HUMAN, ...meta })
  } catch {
    notify({ tone: 'error', text: "That change couldn't be applied. Nothing was modified.", actions: ['dismiss'] })
    return null
  }
  if (!res) return null
  setState({ board: res.board, history: record(s.history, res.tx) })
  saver.queue(res.board)
  return res.tx
}

function afterReplay(board: Board, label: string): void {
  const s = getState()
  setState({
    board,
    selection: s.selection.filter((id) => board.items[id]),
    highlightIds: [],
    resultIds: s.resultIds.filter((id) => board.items[id]),
    announce: label,
  })
  saver.queue(board)
}

export function undoAction(): void {
  const s = getState()
  if (s.editing || s.gestureActive) return
  hooks.cancelRun('undo')
  try {
    const r = undo(getState().board, getState().history)
    if (!r) return
    setState({ history: r.history })
    afterReplay(r.board, `Undid: ${r.tx.label}`)
  } catch {
    notify({ tone: 'error', text: "Couldn't undo that step.", actions: ['dismiss'] })
  }
}
export function redoAction(): void {
  const s = getState()
  if (s.editing || s.gestureActive) return
  hooks.cancelRun('redo')
  try {
    const r = redo(getState().board, getState().history)
    if (!r) return
    setState({ history: r.history })
    afterReplay(r.board, `Redid: ${r.tx.label}`)
  } catch {
    notify({ tone: 'error', text: "Couldn't redo that step.", actions: ['dismiss'] })
  }
}

export function select(ids: Id[], deliberate: boolean): void {
  setState({ selection: ids, selectionDeliberate: deliberate && ids.length > 0, who: false })
}
export function setTool(tool: Tool): void {
  if (getState().editing) commitEditing()
  setState({ tool, preview: null })
}

export function deleteSelection(): void {
  const s = getState()
  const ids = cmd.withGroups(s.board, s.selection)
  if (!ids.length) return
  if (commit(cmd.remove(s.board, ids, env.measurer), { label: 'Delete' })) select([], false)
}
export function duplicateSelection(): void {
  const s = getState()
  if (!s.selection.length) return
  const { changes, newIds } = cmd.duplicate(s.board, s.selection, env.measurer)
  if (commit(changes, { label: 'Duplicate' })) select(newIds, false)
}
export function groupSelection(): void {
  const s = getState()
  commit(cmd.group(s.board, cmd.withGroups(s.board, s.selection)), { label: 'Group' })
}
export function ungroupSelection(): void {
  const s = getState()
  commit(cmd.ungroup(s.board, s.selection), { label: 'Ungroup' })
}
export function nudge(dx: number, dy: number): void {
  const s = getState()
  const ids = cmd.withGroups(s.board, s.selection)
  commit(cmd.move(s.board, ids, dx, dy), { label: 'Move' })
}
export function selectAll(): void {
  select([...getState().board.order], true)
}

// ---- text editing ------------------------------------------------------------
let draftValue = ''
export const setDraft = (v: string) => { draftValue = v }
export const getDraft = () => draftValue
export const DEFAULT_TEXT_WIDTH = 380
export const DEFAULT_FONT_SIZE = 20

export function startTextAt(p: Point): void {
  if (getState().editing) commitEditing()
  const s = getState()
  draftValue = ''
  const editing: Editing = { id: newId('i'), isNew: true, kind: 'text', at: p, width: DEFAULT_TEXT_WIDTH, fontSize: DEFAULT_FONT_SIZE, original: '', priorSelection: s.selectionDeliberate ? s.selection : [] }
  setState({ editing, selection: [], selectionDeliberate: false, tool: 'select', who: false })
}
export function startEditItem(id: Id, at?: Point): void {
  if (getState().editing) commitEditing()
  const s = getState()
  const it = s.board.items[id]
  if (!it) return
  if (it.kind === 'text') {
    draftValue = it.source
    setState({ editing: { id, isNew: false, kind: 'text', at: it.at, width: it.width, fontSize: it.fontSize, original: it.source, priorSelection: [] }, selection: [], selectionDeliberate: false, who: false })
  } else if (it.kind === 'arrow' && at) {
    draftValue = it.label ?? ''
    setState({ editing: { id, isNew: false, kind: 'label', at: { x: at.x - 70, y: at.y - 12 }, width: 180, fontSize: 14, original: it.label ?? '', priorSelection: [] }, selection: [], selectionDeliberate: false, who: false })
  }
}
/** Commit the active editor. Returns the text item id that now holds the words, if any. */
export function commitEditing(): Id | null {
  const s = getState()
  const e = s.editing
  if (!e) return null
  const value = draftValue.replace(/\s+$/, '')
  setState({ editing: null })
  if (e.kind === 'label') {
    commit(cmd.setArrowLabel(s.board, e.id, value.replace(/\n/g, ' ').slice(0, 120)), { label: 'Edit label' })
    return null
  }
  if (e.isNew) {
    if (!value.trim()) return null // an empty new text leaves no trace and no history entry
    const tx = commit(cmd.create([{ id: e.id, kind: 'text', at: e.at, width: e.width, source: value.slice(0, 8000), format: 'rich', fontSize: e.fontSize, style: cmd.userStyle() }]), { label: 'Add text' })
    return tx ? e.id : null
  }
  if (!s.board.items[e.id]) return null
  if (!value.trim()) {
    commit(cmd.remove(s.board, [e.id], env.measurer), { label: 'Delete text' })
    return null
  }
  if (value !== e.original) {
    if (commit(cmd.setText(s.board, e.id, value.slice(0, 8000)), { label: 'Edit text' })) previousSource.set(e.id, e.original)
  }
  return e.id
}
export function cancelEditing(): void {
  if (getState().editing) setState({ editing: null })
}
/** World rect the active editor currently occupies, so placement can avoid typing-in-progress. */
export let editingRect: () => { x: number; y: number; w: number; h: number } | null = () => null
export const setEditingRectProvider = (fn: typeof editingRect) => { editingRect = fn }

// ---- camera ------------------------------------------------------------------
export function zoomBy(factor: number, at?: Point): void {
  const s = getState()
  setState({ camera: zoomAt(s.camera, at ?? { x: s.viewport.w / 2, y: s.viewport.h / 2 }, factor) })
}
export function fitAll(): void {
  const s = getState()
  const b = boundsOfMany(s.board.order, s.board, env.measurer)
  setState({ camera: b ? fitRect(b, s.viewport) : { pan: { x: 0, y: 0 }, zoom: 1 } })
}
export function fitIds(ids: Id[], maxZoom = 1.25): void {
  const s = getState()
  const b = boundsOfMany(ids, s.board, env.measurer)
  if (b) setState({ camera: fitRect(b, s.viewport, 96, Math.max(maxZoom, Math.min(s.camera.zoom, 1.5))) })
}
export function fitSelection(): void {
  const s = getState()
  if (s.selection.length) fitIds(s.selection)
  else fitAll()
}

// ---- document replacement ------------------------------------------------------
export async function replaceBoard(next: Board, why: string): Promise<void> {
  hooks.cancelRun('replace')
  const s = getState()
  const old = s.board
  previousSource.clear()
  saver.adopt(next, false)
  setState({ board: next, history: emptyHistory(), selection: [], selectionDeliberate: false, editing: null, preview: null, highlightIds: [], resultIds: [], presence: null, who: false, announce: why })
  try {
    // The outgoing board stays in the database and is also kept as a recovery copy.
    await writeBoard(next, saver.writer, null, old.order.length ? { makeCurrent: true, recoveryOf: old } : { makeCurrent: true })
    saver.adopt(next, true)
    setState({ save: 'saved' })
  } catch {
    saver.queue(next)
  }
}

export async function newBoard(): Promise<void> {
  const s = getState()
  if (s.board.order.length && !window.confirm('Start a new board? The current one is kept as a recovery copy.')) return
  await replaceBoard(emptyBoard(), 'New board')
  setState({ camera: { pan: { x: 0, y: 0 }, zoom: 1 } })
}

export async function importText(text: string): Promise<boolean> {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    notify({ tone: 'error', text: "That file isn't valid JSON. Your board is unchanged.", actions: ['dismiss'] })
    return false
  }
  // Validate entirely in memory before touching the current board.
  const parsed = parseBoard(raw)
  if (!parsed.ok) {
    notify({ tone: 'error', text: `${parsed.reason} Your board is unchanged.`, actions: ['dismiss'] })
    return false
  }
  const s = getState()
  if (s.board.order.length && !window.confirm('Replace the current board with the imported one? A recovery copy is kept.')) return false
  await replaceBoard({ ...parsed.board, id: newId('b') }, 'Board imported')
  fitAll()
  return true
}

export function exportBoard(): void {
  const board = getState().board
  const blob = new Blob([exportJson(board)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${board.title.replace(/[^\w-]+/g, '-').slice(0, 60) || 'board'}.board.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export function setNote(note: string): void {
  const v = note.slice(0, 600)
  setState({ note: v })
  void setMeta('note', v || undefined).catch(() => undefined)
}
export function renameBoard(title: string): void {
  const s = getState()
  const board = { ...s.board, title: title.slice(0, 200) || 'Untitled board' }
  setState({ board })
  saver.queue(board)
}
