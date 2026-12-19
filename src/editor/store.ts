/** Editor state in one small external store. Only `board` is the document; the rest is transient. */
import { useSyncExternalStore } from 'react'
import type { ErrorCode, Status } from '../../shared/contracts.ts'
import type { Camera } from '../board/geometry.ts'
import { emptyHistory, type History } from '../board/history.ts'
import { emptyBoard, type ActorId, type Board, type Endpoint, type Id, type Point, type Rect } from '../board/types.ts'
import type { SaveState } from '../storage/db.ts'

export type Tool = 'select' | 'pen' | 'shape' | 'text' | 'rect' | 'ellipse' | 'arrow'
export type RunPhase = 'idle' | 'preparing' | 'requesting' | 'validating' | 'placing' | 'done' | 'stopped'

export type Preview =
  | { kind: 'ink'; points: Point[] }
  | { kind: 'shape'; shape: 'rect' | 'ellipse'; box: Rect }
  | { kind: 'arrow'; from: Endpoint; to: Endpoint; snapId: Id | null }
  | { kind: 'move'; ids: Id[]; dx: number; dy: number }
  | { kind: 'resize'; id: Id; box: Rect }
  | { kind: 'marquee'; box: Rect; ids: Id[] }

/** Transient only: never saved, exported, cropped or hit-tested (brief §4.6). */
export type Presence = {
  actorId: ActorId
  worldPoint: Point
  phase: 'pointing' | 'drawing' | 'focus' | 'waiting' | 'placing'
  targetId?: Id
  runId?: Id
  label: string
  fading?: boolean
}

export type NoticeAction = 'retry' | 'settings' | 'export' | 'show' | 'reload' | 'dismiss'
export type Notice = { id: number; tone: 'info' | 'error'; text: string; actions: NoticeAction[]; code?: ErrorCode; sticky?: boolean }

export type Editing = { id: Id; isNew: boolean; kind: 'text' | 'label'; at: Point; width: number; fontSize: number; original: string; priorSelection: Id[] }

export type EditorState = {
  board: Board
  history: History
  camera: Camera
  viewport: { w: number; h: number }
  selection: Id[]
  selectionDeliberate: boolean
  tool: Tool
  spaceHeld: boolean
  editing: Editing | null
  preview: Preview | null
  gestureActive: boolean
  run: { phase: RunPhase; runId: Id | null; focusRects: Rect[] }
  presence: Presence | null
  highlightIds: Id[]
  resultIds: Id[]
  notice: Notice | null
  status: Status | null
  save: SaveState
  note: string
  dialog: null | 'settings' | 'preview' | 'objects' | 'consent'
  who: boolean
  fontVersion: number
  announce: string
  ready: boolean
  /** Hold-to-talk transcript so far; null when not listening. */
  listening: string | null
  /** Marks the live collaborator is drawing right now: they animate in. Transient. */
  drawIds: Id[]
  /** The stroke the live collaborator is in the middle of: drawn as it grows, replaced by the real mark when whole. */
  liveGhost: { lines: Point[][]; ink: string; width: number } | null
  /** A short spoken aside from the live collaborator; null when silent. */
  say: string | null
  /** Which live model the latest turn is with, after any fallback: labels the status and its words. */
  agentLabel: string | null
  /** What hold-to-talk heard, shown briefly while the collaborator starts on it. */
  heard: string | null
}

export const initialState = (): EditorState => ({
  board: emptyBoard(),
  history: emptyHistory(),
  camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  viewport: { w: 1280, h: 720 },
  selection: [],
  selectionDeliberate: false,
  tool: 'select',
  spaceHeld: false,
  editing: null,
  preview: null,
  gestureActive: false,
  run: { phase: 'idle', runId: null, focusRects: [] },
  presence: null,
  highlightIds: [],
  resultIds: [],
  notice: null,
  status: null,
  save: 'saved',
  note: '',
  dialog: null,
  who: false,
  fontVersion: 0,
  announce: '',
  ready: false,
  listening: null,
  drawIds: [],
  liveGhost: null,
  say: null,
  agentLabel: null,
  heard: null,
})

let state = initialState()
const listeners = new Set<() => void>()

export const getState = () => state
export function setState(patch: Partial<EditorState> | ((s: EditorState) => Partial<EditorState>)): void {
  const p = typeof patch === 'function' ? patch(state) : patch
  state = { ...state, ...p }
  for (const l of listeners) l()
}
export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
export function useEditor<T>(selector: (s: EditorState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state))
}
export function resetStore(): void {
  state = initialState()
  for (const l of listeners) l()
}

let noticeSeq = 0
export function notify(n: Omit<Notice, 'id'> | null): void {
  setState({ notice: n ? { ...n, id: ++noticeSeq } : null, ...(n ? { announce: n.text } : {}) })
}

export const viewportWorld = (s: EditorState = state): Rect => ({
  x: -s.camera.pan.x / s.camera.zoom,
  y: -s.camera.pan.y / s.camera.zoom,
  w: s.viewport.w / s.camera.zoom,
  h: s.viewport.h / s.camera.zoom,
})
