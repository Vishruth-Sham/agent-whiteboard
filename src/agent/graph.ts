/**
 * The "graph" operation: the collaborator lists nodes and edges, and dagre (MIT) lays them out
 * as a layered diagram, so a flowchart or a dependency graph comes out evenly spaced with arrows
 * that do not cross boxes, without the model doing coordinate arithmetic. The result is a plain
 * sequence of box and arrow operations, drawn one by one like anything else the model writes.
 */
import dagre from '@dagrejs/dagre'
import type { LiveOp } from '../../shared/live.ts'
import type { Measurer } from '../board/geometry.ts'

type GraphOp = Extract<LiveOp, { op: 'graph' }>
type Expanded = { size: { w: number; h: number }; ops: LiveOp[] }

const FONT = 18
const WRAP = 200
const PAD_X = 18
const PAD_Y = 12
const MIN_W = 110
const MIN_H = 56

function measure(text: string, m: Measurer): { w: number; h: number } {
  const s = m.text({ id: 'probe', kind: 'text', at: { x: 0, y: 0 }, source: text || ' ', format: 'rich', fontSize: FONT, width: WRAP, align: 'center', style: { ink: '#000000', strokeWidth: 1 } } as never)
  return { w: Math.max(MIN_W, Math.ceil(s.w) + PAD_X * 2), h: Math.max(MIN_H, Math.ceil(s.h) + PAD_Y * 2) }
}

/** Lay the graph out and turn it into box and arrow operations in local coordinates (top-left 0,0). */
export function expandGraph(op: GraphOp, m: Measurer): Expanded {
  const g = new dagre.graphlib.Graph({ multigraph: true })
  const right = op.dir === 'right'
  g.setGraph({ rankdir: right ? 'LR' : 'TB', nodesep: right ? 40 : 60, ranksep: right ? 80 : 70, edgesep: 20, marginx: 0, marginy: 0 })
  g.setDefaultEdgeLabel(() => ({}))
  const nodes = new Map<string, GraphOp['nodes'][number]>()
  for (const n of op.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n)
  for (const n of nodes.values()) {
    const s = measure(n.text, m)
    // An ellipse needs more room than a box for the same text.
    g.setNode(n.id, n.shape === 'ellipse' ? { width: s.w * 1.25, height: s.h * 1.2 } : { width: s.w, height: s.h })
  }
  const edges = (op.edges ?? []).filter((e) => nodes.has(e.from) && nodes.has(e.to) && e.from !== e.to)
  edges.forEach((e, i) => {
    const label = e.label?.trim()
    const lw = label ? Math.min(260, label.length * 8 + 14) : 0
    g.setEdge(e.from, e.to, label ? { width: lw, height: 22, labelpos: 'c' } : {}, `e${i}`)
  })
  dagre.layout(g)
  const gw = Math.ceil(g.graph().width ?? 0), gh = Math.ceil(g.graph().height ?? 0)

  // Draw in reading order (rank by rank), each arrow as soon as both its ends exist.
  const placed = [...nodes.values()].map((n) => ({ n, l: g.node(n.id) })).sort((a, b) => (right ? a.l.x - b.l.x || a.l.y - b.l.y : a.l.y - b.l.y || a.l.x - b.l.x))
  // A straight arrow is best. Keep dagre's route only when the straight line would cut through
  // another box (an edge that skips a rank, or one that goes back up).
  const crosses = (from: string, to: string): boolean => {
    const a = g.node(from), b = g.node(to)
    for (const id of nodes.keys()) {
      if (id === from || id === to) continue
      const n = g.node(id)
      const r = { x: n.x - n.width / 2 - 8, y: n.y - n.height / 2 - 8, w: n.width + 16, h: n.height + 16 }
      for (let k = 1; k < 24; k++) {
        const t = k / 24, x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t
        if (x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h) return true
      }
    }
    return false
  }
  const via = (e: (typeof edges)[number], i: number): { via?: Array<[number, number]> } => {
    if (!crosses(e.from, e.to)) return {}
    const inner = (g.edge({ v: e.from, w: e.to, name: `e${i}` })?.points ?? []).slice(1, -1)
    return inner.length ? { via: inner.slice(0, 8).map((p: { x: number; y: number }) => [Math.round(p.x), Math.round(p.y)] as [number, number]) } : {}
  }
  const done = new Set<string>()
  const pending = edges.map((e) => e)
  const ops: LiveOp[] = []
  for (const { n, l } of placed) {
    ops.push({
      op: 'box', id: n.id, x: Math.round(l.x - l.width / 2), y: Math.round(l.y - l.height / 2), w: Math.round(l.width), h: Math.round(l.height), text: n.text,
      ...(n.shape === 'ellipse' ? { shape: 'ellipse' as const } : {}), ...(n.color ?? op.color ? { color: n.color ?? op.color } : {}), ...(n.fill ? { fill: n.fill } : {}),
    })
    done.add(n.id)
    for (let i = 0; i < pending.length; i++) {
      const e = pending[i]!
      if (!done.has(e.from) || !done.has(e.to)) continue
      pending.splice(i--, 1)
      ops.push({ op: 'arrow', from: e.from, to: e.to, ...via(e, edges.indexOf(e)), ...(e.label?.trim() ? { label: e.label.trim() } : {}), ...(e.dashed ? { dashed: true } : {}), ...(op.color ? { color: op.color } : {}) })
    }
  }
  return { size: { w: Math.max(gw, MIN_W), h: Math.max(gh, MIN_H) }, ops }
}
