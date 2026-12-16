/**
 * Linear undo/redo over transaction patches. Undo and redo are themselves
 * committed changes: revisions only ever increase, and a ChangeRecord names the
 * human who initiated the replay while item stamps keep their original authors.
 */
import { pushRecord, type Tx } from './commands.ts'
import { HUMAN, checkInvariants, newId, type Board, type ChangeRecord, type Item } from './types.ts'

export const MAX_HISTORY = 100
export const MAX_HISTORY_BYTES = 20 * 1024 * 1024

export type History = { undo: Tx[]; redo: Tx[] }
export const emptyHistory = (): History => ({ undo: [], redo: [] })

export function record(h: History, tx: Tx): History {
  const undo = [...h.undo, tx]
  let bytes = undo.reduce((n, t) => n + t.bytes, 0)
  while (undo.length > MAX_HISTORY || (bytes > MAX_HISTORY_BYTES && undo.length > 1)) bytes -= undo.shift()!.bytes
  return { undo, redo: [] }
}

function replay(board: Board, tx: Tx, dir: 'undo' | 'redo'): Board {
  const revision = board.revision + 1
  const items = { ...board.items }
  const changes: ChangeRecord['changes'] = []
  // Undo walks the patches backwards so an item patched twice in one transaction ends at its first `before`.
  for (const p of dir === 'undo' ? [...tx.patches].reverse() : tx.patches) {
    const target: Item | null = dir === 'undo' ? p.before : p.after
    // Stamps come from the patch (original authors); only modifiedRev moves, for stale detection.
    if (target) items[p.id] = { ...target, modifiedRev: revision }
    else delete items[p.id]
  }
  for (const p of tx.patches) changes.push({ itemId: p.id, action: dir })
  const order = (dir === 'undo' ? tx.orderBefore : tx.orderAfter) ?? board.order
  const rec: ChangeRecord = { txId: newId('t'), revision, actorId: HUMAN, reversesTxId: tx.id, changes }
  if (tx.runId) rec.runId = tx.runId
  const next: Board = { ...board, revision, items, order, recentChanges: pushRecord(board, rec) }
  const la = dir === 'undo' ? tx.lastAppliedBefore : tx.lastAppliedAfter
  if (la) next.lastApplied = la
  else delete next.lastApplied
  checkInvariants(next)
  return next
}

export function undo(board: Board, h: History): { board: Board; history: History; tx: Tx } | null {
  const tx = h.undo[h.undo.length - 1]
  if (!tx) return null
  return { board: replay(board, tx, 'undo'), history: { undo: h.undo.slice(0, -1), redo: [...h.redo, tx] }, tx }
}

export function redo(board: Board, h: History): { board: Board; history: History; tx: Tx } | null {
  const tx = h.redo[h.redo.length - 1]
  if (!tx) return null
  return { board: replay(board, tx, 'redo'), history: { undo: [...h.undo, tx], redo: h.redo.slice(0, -1) }, tx }
}
