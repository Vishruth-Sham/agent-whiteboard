/**
 * Local persistence (brief §9): IndexedDB with coalesced, serialised saves,
 * stale-tab detection and a recovery copy on replacement. Boards are validated
 * on the way in; an unreadable stored board is never overwritten silently.
 */
import type { Camera } from '../board/geometry.ts'
import { parseBoard, type Board, type Id } from '../board/types.ts'

const DB_NAME = 'agent-whiteboard'
const DB_VERSION = 1
type StoredBoard = { id: Id; revision: number; writer: string; savedAt: number; board: unknown }

export class SaveConflict extends Error {}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('boards')) db.createObjectStore('boards', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('indexeddb open failed'))
    req.onblocked = () => reject(new Error('indexeddb blocked'))
  })
}

let dbp: Promise<IDBDatabase> | null = null
const db = () => (dbp ??= open().catch((e) => { dbp = null; throw e }))
const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('indexeddb write failed'))
    tx.onabort = () => reject(tx.error ?? new Error('indexeddb aborted'))
  })
const get = <T,>(store: IDBObjectStore, key: IDBValidKey) =>
  new Promise<T | undefined>((resolve, reject) => {
    const r = store.get(key)
    r.onsuccess = () => resolve(r.result as T | undefined)
    r.onerror = () => reject(r.error)
  })

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const d = await db()
  return get<T>(d.transaction('meta').objectStore('meta'), key)
}
export async function setMeta(key: string, value: unknown): Promise<void> {
  const d = await db()
  const tx = d.transaction('meta', 'readwrite')
  if (value === undefined) tx.objectStore('meta').delete(key)
  else tx.objectStore('meta').put(value, key)
  await done(tx)
}

export type Loaded =
  | { kind: 'ok'; board: Board; view?: Camera }
  | { kind: 'none' }
  | { kind: 'damaged'; reason: string; raw: unknown }

export async function loadCurrent(): Promise<Loaded> {
  const d = await db()
  const id = await get<Id>(d.transaction('meta').objectStore('meta'), 'current')
  if (!id) return { kind: 'none' }
  const row = await get<StoredBoard>(d.transaction('boards').objectStore('boards'), id)
  if (!row) return { kind: 'none' }
  const parsed = parseBoard(row.board)
  if (!parsed.ok) return { kind: 'damaged', reason: parsed.reason, raw: row.board }
  const view = await getMeta<Camera>(`view:${id}`)
  return view ? { kind: 'ok', board: parsed.board, view } : { kind: 'ok', board: parsed.board }
}

/**
 * Write the board and recovery metadata in one transaction. Rejects with
 * SaveConflict when another tab has written a revision this tab never saw.
 */
export async function writeBoard(board: Board, writer: string, lastSeenRev: number | null, opts: { makeCurrent?: boolean; recoveryOf?: Board } = {}): Promise<void> {
  const d = await db()
  const tx = d.transaction(['boards', 'meta'], 'readwrite')
  const boards = tx.objectStore('boards'), meta = tx.objectStore('meta')
  const existing = await get<StoredBoard>(boards, board.id)
  if (existing && existing.writer !== writer && lastSeenRev !== null && existing.revision !== lastSeenRev) {
    tx.abort()
    throw new SaveConflict('newer revision saved by another tab')
  }
  const row: StoredBoard = { id: board.id, revision: board.revision, writer, savedAt: Date.now(), board }
  boards.put(row)
  if (opts.makeCurrent) meta.put(board.id, 'current')
  if (opts.recoveryOf) meta.put({ savedAt: Date.now(), board: opts.recoveryOf }, 'recovery')
  await done(tx)
}

export type SaveState = 'saved' | 'saving' | 'dirty' | 'failed' | 'conflict'

/** Coalesces bursts (~250 ms), serialises writes and keeps the dirty flag until the newest revision is durable. */
export class Saver {
  private pending: Board | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private writing = false
  private lastSeenRev: number | null = null
  private halted = false
  readonly writer = Math.random().toString(36).slice(2, 10)
  constructor(
    private onState: (s: SaveState) => void,
    private write: typeof writeBoard = writeBoard,
    private delay = 250,
  ) {}

  /** Call when a board is loaded or replaced, so conflict detection has a baseline. */
  adopt(board: Board, persisted: boolean): void {
    this.halted = false
    this.pending = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.lastSeenRev = persisted ? board.revision : null
  }
  queue(board: Board): void {
    if (this.halted) return
    this.pending = board
    this.onState('dirty')
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), this.delay)
  }
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.writing || this.halted) return
    this.writing = true
    try {
      while (this.pending) {
        const board = this.pending
        this.pending = null
        this.onState('saving')
        try {
          await this.write(board, this.writer, this.lastSeenRev, { makeCurrent: true })
          this.lastSeenRev = board.revision
        } catch (e) {
          this.pending ??= board
          if (e instanceof SaveConflict) {
            this.halted = true
            this.onState('conflict')
          } else this.onState('failed')
          return
        }
      }
      this.onState('saved')
    } finally {
      this.writing = false
    }
  }
  retry(): void {
    if (this.halted) return
    void this.flush()
  }
  get dirty(): boolean {
    return !!this.pending || this.writing
  }
}

export function exportJson(board: Board): string {
  return JSON.stringify(board, null, 2)
}
