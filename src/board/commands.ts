/**
 * Pure document commands. A command returns a list of Changes; `applyEdit`
 * turns them into the next board plus an undoable transaction, stamping
 * authorship from the dispatching actor (never from model output).
 */
import {
  arrowPoints,
  boundsOf,
  type Measurer,
} from './geometry.ts'
import {
  AGENT,
  HUMAN,
  ItemSchema,
  MAX_RECENT_CHANGES,
  checkInvariants,
  newId,
  originOf,
  type ActionKind,
  type ActorId,
  type ArrowItem,
  type Attribution,
  type Board,
  type ChangeRecord,
  type Endpoint,
  type Id,
  type Item,
  type LastApplied,
  type Point,
  type Rect,
  type Stamp,
  type Style,
} from './types.ts'

/** 'derived' = recomputed consequence (frozen endpoint, pruned hint); it carries no authorship. */
export type Change = { id: Id; after: Item | null; action: ActionKind | 'derived' }

export type Patch = { id: Id; before: Item | null; after: Item | null }
export type Tx = {
  id: Id
  label: string
  actorId: ActorId
  runId?: Id
  patches: Patch[]
  orderBefore: Id[] | null
  orderAfter: Id[] | null
  lastAppliedBefore: LastApplied | undefined
  lastAppliedAfter: LastApplied | undefined
  bytes: number
}

export type EditMeta = {
  actorId: ActorId
  label: string
  runId?: Id
  providerLabel?: string
  /** Explicit z-order after the edit. Defaults to appending created ids. */
  order?: Id[]
  lastApplied?: LastApplied
}

const PLACEHOLDER: Stamp = { actorId: HUMAN, revision: 0, action: 'create' }
const BLANK: Attribution = { origin: PLACEHOLDER, lastAction: PLACEHOLDER, content: PLACEHOLDER, geometry: PLACEHOLDER, style: PLACEHOLDER }

export const USER_INK = '#23282D'
export const AGENT_INK = '#234D86'
export const userStyle = (): Style => ({ ink: USER_INK, strokeWidth: 2.2 })
export const agentStyle = (): Style => ({ ink: AGENT_INK, strokeWidth: 1.8 })

type Draft<T extends Item> = T extends Item ? Omit<T, 'createdBy' | 'lastEditedBy' | 'createdRev' | 'modifiedRev' | 'attribution'> : never
export type ItemDraft = Draft<Item>

/** Fill bookkeeping fields with placeholders; applyEdit overwrites them on commit. */
export function draft(d: ItemDraft): Item {
  return { ...d, createdBy: 'human', lastEditedBy: 'human', createdRev: 0, modifiedRev: 0, attribution: BLANK } as Item
}

export const create = (items: ItemDraft[]): Change[] => items.map((d) => ({ id: d.id, after: draft(d), action: 'create' as const }))

const shift = (p: Point, dx: number, dy: number): Point => ({ x: p.x + dx, y: p.y + dy })

export function translateItem(it: Item, dx: number, dy: number): Item {
  switch (it.kind) {
    case 'ink': return { ...it, points: it.points.map((p) => shift(p, dx, dy)) }
    case 'rect':
    case 'ellipse': return { ...it, box: { ...it.box, x: it.box.x + dx, y: it.box.y + dy } }
    case 'text': return { ...it, at: shift(it.at, dx, dy) }
    case 'arrow': {
      const ep = (e: Endpoint): Endpoint => (e.type === 'point' ? { type: 'point', p: shift(e.p, dx, dy) } : e)
      return { ...it, from: ep(it.from), to: ep(it.to), bends: it.bends.map((p) => shift(p, dx, dy)) }
    }
  }
}

/** Move items. Arrows bound to moved items follow by derivation and are not listed as changes. */
export function move(board: Board, ids: Id[], dx: number, dy: number): Change[] {
  if (!dx && !dy) return []
  const out: Change[] = []
  for (const id of ids) {
    const it = board.items[id]
    if (!it) continue
    const next = translateItem(it, dx, dy)
    if (it.kind === 'arrow' && it.from.type !== 'point' && it.to.type !== 'point' && !it.bends.length) continue
    out.push({ id, after: next, action: 'move' })
  }
  return out
}

export function resize(board: Board, id: Id, box: Rect): Change[] {
  const it = board.items[id]
  if (!it) return []
  const w = Math.max(box.w, 4), h = Math.max(box.h, 4)
  if (it.kind === 'rect' || it.kind === 'ellipse') return [{ id, after: { ...it, box: { x: box.x, y: box.y, w, h } }, action: 'resize' }]
  if (it.kind === 'text') return [{ id, after: { ...it, at: { x: box.x, y: it.at.y }, width: Math.max(40, Math.min(2400, box.w)) }, action: 'resize' }]
  return []
}

export function setText(board: Board, id: Id, source: string): Change[] {
  const it = board.items[id]
  if (!it || it.kind !== 'text' || it.source === source) return []
  return [{ id, after: { ...it, source }, action: 'editContent' }]
}

export function setArrowLabel(board: Board, id: Id, label: string): Change[] {
  const it = board.items[id]
  if (!it || it.kind !== 'arrow' || (it.label ?? '') === label) return []
  const next: ArrowItem = { ...it }
  if (label) next.label = label
  else delete next.label
  return [{ id, after: next, action: 'editContent' }]
}

export function rebind(board: Board, id: Id, end: 'from' | 'to', ep: Endpoint): Change[] {
  const it = board.items[id]
  if (!it || it.kind !== 'arrow') return []
  return [{ id, after: { ...it, [end]: ep }, action: 'bind' }]
}

export function restyle(board: Board, ids: Id[], style: Partial<Style>): Change[] {
  const out: Change[] = []
  for (const id of ids) {
    const it = board.items[id]
    if (it) out.push({ id, after: { ...it, style: { ...it.style, ...style } }, action: 'restyle' })
  }
  return out
}

/** Selection expanded to whole explicit groups. */
export function withGroups(board: Board, ids: Iterable<Id>): Id[] {
  const set = new Set<Id>()
  const groups = new Set<Id>()
  for (const id of ids) {
    const it = board.items[id]
    if (!it) continue
    set.add(id)
    if (it.groupId) groups.add(it.groupId)
  }
  if (groups.size) for (const id of board.order) if (groups.has(board.items[id]?.groupId ?? '')) set.add(id)
  return board.order.filter((id) => set.has(id))
}

export function remove(board: Board, ids: Id[], m: Measurer): Change[] {
  const gone = new Set(ids.filter((id) => board.items[id]))
  const out: Change[] = [...gone].map((id) => ({ id, after: null, action: 'delete' as const }))
  for (const id of board.order) {
    if (gone.has(id)) continue
    const it = board.items[id]!
    let next: Item = it
    if (it.kind === 'arrow') {
      // Freeze surviving endpoints at their last resolved position. Arrows riding on a deleted arrow too.
      const pts = arrowPoints(it, board, m)
      const freeze = (ep: Endpoint, p: Point): Endpoint => (ep.type !== 'point' && gone.has(ep.itemId) ? { type: 'point', p } : ep)
      const from = freeze(it.from, pts[0]!), to = freeze(it.to, pts[pts.length - 1]!)
      if (from !== it.from || to !== it.to) next = { ...it, from, to }
    }
    if (next.relatesTo?.some((r) => gone.has(r))) next = { ...next, relatesTo: next.relatesTo.filter((r) => !gone.has(r)) }
    if (next !== it) out.push({ id, after: next, action: 'derived' })
  }
  return out
}

export function group(board: Board, ids: Id[]): Change[] {
  const live = ids.filter((id) => board.items[id])
  if (live.length < 2) return []
  const groupId = newId('g')
  return live.map((id) => ({ id, after: { ...board.items[id]!, groupId }, action: 'group' as const }))
}

export function ungroup(board: Board, ids: Id[]): Change[] {
  const out: Change[] = []
  for (const id of withGroups(board, ids)) {
    const it = board.items[id]!
    if (!it.groupId) continue
    const next = { ...it }
    delete next.groupId
    out.push({ id, after: next, action: 'group' })
  }
  return out
}

/** Copies with internal references remapped. External bindings are frozen to points. */
export function duplicate(board: Board, ids: Id[], m: Measurer, offset = 16): { changes: Change[]; newIds: Id[] } {
  const src = withGroups(board, ids)
  const map = new Map<Id, Id>(src.map((id) => [id, newId('i')]))
  const groupMap = new Map<Id, Id>()
  const changes: Change[] = []
  for (const id of src) {
    const it = board.items[id]!
    let copy: Item = translateItem(structuredClone(it), offset, offset)
    copy.id = map.get(id)!
    if (it.groupId) {
      if (!groupMap.has(it.groupId)) groupMap.set(it.groupId, newId('g'))
      copy.groupId = groupMap.get(it.groupId)!
    }
    delete copy.runId
    if (copy.relatesTo) copy.relatesTo = copy.relatesTo.map((r) => map.get(r) ?? r)
    if (copy.kind === 'arrow' && it.kind === 'arrow') {
      const pts = arrowPoints(it, board, m)
      const remap = (ep: Endpoint, p: Point): Endpoint => {
        if (ep.type === 'point') return ep
        const to = map.get(ep.itemId)
        return to ? { ...ep, itemId: to } : { type: 'point', p: shift(p, offset, offset) }
      }
      copy = { ...copy, from: remap(it.from, pts[0]!), to: remap(it.to, pts[pts.length - 1]!) }
    }
    copy.attribution = { ...it.attribution, copiedFrom: id }
    changes.push({ id: copy.id, after: copy, action: 'duplicate' })
  }
  return { changes, newIds: [...map.values()] }
}

function stampItem(prev: Item | null, next: Item, action: ActionKind | 'derived', stamp: Stamp, revision: number): Item {
  if (action === 'derived') return { ...next, modifiedRev: revision }
  const s: Stamp = { ...stamp, action }
  let a: Attribution
  if (action === 'create' || !prev && action !== 'duplicate') {
    a = { origin: s, lastAction: s, content: s, geometry: s, style: s }
  } else if (action === 'duplicate') {
    // A human-made copy: new origin and geometry, wording still credited to whoever wrote it.
    a = { origin: s, lastAction: s, content: next.attribution.content, geometry: s, style: next.attribution.style, copiedFrom: next.attribution.copiedFrom }
  } else {
    a = { ...(prev ?? next).attribution, lastAction: s }
    if (action === 'editContent') a.content = s
    else if (action === 'move' || action === 'resize' || action === 'bind') a.geometry = s
    else if (action === 'restyle') a.style = s
  }
  const created = action === 'create' || action === 'duplicate' || !prev
  return {
    ...next,
    attribution: a,
    createdBy: originOf(a.origin.actorId),
    lastEditedBy: originOf(a.lastAction.actorId),
    createdRev: created ? revision : prev!.createdRev,
    modifiedRev: revision,
    ...(created && stamp.runId ? { runId: stamp.runId } : {}),
  } as Item
}

export function pushRecord(board: Board, rec: ChangeRecord): ChangeRecord[] {
  const list = [...board.recentChanges, rec]
  return list.length > MAX_RECENT_CHANGES ? list.slice(list.length - MAX_RECENT_CHANGES) : list
}

/**
 * The only way the document changes (besides undo/redo, which replay these patches).
 * Validates the whole next state before returning; throws without side effects.
 */
export function applyEdit(board: Board, changes: Change[], meta: EditMeta): { board: Board; tx: Tx } | null {
  if (!changes.length) return null
  const revision = board.revision + 1
  const stamp: Stamp = { actorId: meta.actorId, revision, action: 'create' }
  if (meta.runId) stamp.runId = meta.runId
  if (meta.providerLabel && meta.actorId === AGENT) stamp.providerLabel = meta.providerLabel
  const items = { ...board.items }
  const patches: Patch[] = []
  const created: Id[] = []
  const removed = new Set<Id>()
  const recChanges: ChangeRecord['changes'] = []
  for (const c of changes) {
    const before = Object.hasOwn(items, c.id) ? items[c.id]! : null
    if (!before && !c.after) continue
    let after: Item | null = null
    if (c.after) {
      after = ItemSchema.parse(stampItem(before, c.after, c.action, stamp, revision))
      items[c.id] = after
      if (!before) created.push(c.id)
    } else {
      delete items[c.id]
      removed.add(c.id)
    }
    patches.push({ id: c.id, before, after })
    if (c.action !== 'derived') recChanges.push({ itemId: c.id, action: c.action })
  }
  if (!patches.length) return null
  const structural = created.length > 0 || removed.size > 0 || !!meta.order
  const order = meta.order ?? (structural ? [...board.order.filter((id) => !removed.has(id)), ...created] : board.order)
  const txId = newId('t')
  const rec: ChangeRecord = { txId, revision, actorId: meta.actorId, changes: recChanges }
  if (meta.runId) rec.runId = meta.runId
  const next: Board = { ...board, revision, items, order, recentChanges: pushRecord(board, rec) }
  if (meta.lastApplied) next.lastApplied = meta.lastApplied
  // A rebind onto an arrow can create a chain through riders that are not in this patch set: scan everything.
  const rides = patches.some((p) => p.after?.kind === 'arrow' && (p.after.from.type === 'onArrow' || p.after.to.type === 'onArrow'))
  if (structural || rides) checkInvariants(next)
  else checkInvariants(next, patches.map((p) => p.id))
  const tx: Tx = {
    id: txId,
    label: meta.label,
    actorId: meta.actorId,
    patches,
    orderBefore: structural ? board.order : null,
    orderAfter: structural ? order : null,
    lastAppliedBefore: board.lastApplied,
    lastAppliedAfter: next.lastApplied,
    bytes: 0,
  }
  if (meta.runId) tx.runId = meta.runId
  tx.bytes = JSON.stringify(patches).length * 2
  return { board: next, tx }
}

/** Bounds before and after a change set, for dirty-region style bookkeeping. */
export function changedBounds(board: Board, ids: Id[], m: Measurer): Rect[] {
  return ids.flatMap((id) => (board.items[id] ? [boundsOf(board.items[id]!, board, m)] : []))
}
