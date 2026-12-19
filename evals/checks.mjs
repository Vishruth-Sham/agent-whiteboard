/**
 * Automatic checks on what ended up on the board. Pure functions over the layout dump
 * (window.__wb.layout()) and the action stream, so they can be unit-run without a browser.
 */
const inter = (a, b) => ({ w: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) })
const shrink = (r, p) => ({ x: r.x + p, y: r.y + p, w: Math.max(0, r.w - 2 * p), h: Math.max(0, r.h - 2 * p) })
const containsR = (a, b) => b.x >= a.x - 1 && b.y >= a.y - 1 && b.x + b.w <= a.x + a.w + 1 && b.y + b.h <= a.y + a.h + 1
function segHitsRect(a, b, r) {
  // Liang-Barsky clip of segment ab against r.
  let t0 = 0, t1 = 1
  const dx = b.x - a.x, dy = b.y - a.y
  for (const [p, q] of [[-dx, a.x - r.x], [dx, r.x + r.w - a.x], [-dy, a.y - r.y], [dy, r.y + r.h - a.y]]) {
    if (p === 0) { if (q < 0) return false; continue }
    const t = q / p
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t } else { if (t < t0) return false; if (t < t1) t1 = t }
  }
  return t1 - t0 > 0 && Math.hypot(dx, dy) * (t1 - t0) > 3
}
const lineHits = (pts, r) => pts.some((p, i) => i > 0 && segHitsRect(pts[i - 1], p, r))
const short = (t) => JSON.stringify((t ?? '').replace(/\s+/g, ' ').slice(0, 28))

/** Layout defects a careful person would not leave behind. Returns [{ type, detail }]. */
export function layoutDefects(layout) {
  const out = []
  const texts = layout.filter((i) => i.kind === 'text' && i.b.w > 0)
  const shapes = layout.filter((i) => i.kind === 'rect' || i.kind === 'ellipse')
  const lines = layout.filter((i) => i.line && i.line.length > 1)
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const o = inter(texts[i].b, texts[j].b)
    if (o.w > 4 && o.h > 4) out.push({ type: 'text-overlap', detail: `${short(texts[i].text)} over ${short(texts[j].text)}` })
  }
  for (const t of texts) {
    const core = shrink(t.b, 3)
    if (core.w <= 0 || core.h <= 0) continue
    for (const l of lines) {
      if (l.group && l.group === t.group) continue
      // A filled blob behind a label (a highlighted region) is deliberate; a stroke through it is not.
      if (l.kind === 'ink' && l.filled && containsR(l.b, t.b)) continue
      if (lineHits(l.line, core)) out.push({ type: l.kind === 'arrow' ? 'arrow-through-text' : 'line-through-text', detail: short(t.text) })
    }
    for (const s of shapes) {
      if (s.group && s.group === t.group) {
        if (!containsR(s.b, t.b)) out.push({ type: 'text-spills-box', detail: short(t.text) })
        continue
      }
      const o = inter(s.b, core)
      if (o.w > 0 && o.h > 0 && !containsR(s.b, core)) out.push({ type: 'box-edge-through-text', detail: short(t.text) })
    }
  }
  for (const a of layout.filter((i) => i.kind === 'arrow' && i.label)) {
    for (const t of texts) { const o = inter(a.label, t.b); if (o.w > 4 && o.h > 4) out.push({ type: 'text-overlap', detail: `arrow label over ${short(t.text)}` }) }
  }
  for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) {
    const a = shapes[i].b, b = shapes[j].b, o = inter(a, b)
    if (o.w <= 2 || o.h <= 2 || containsR(a, b) || containsR(b, a)) continue
    if (o.w * o.h > 0.05 * Math.min(a.w * a.h, b.w * b.h)) out.push({ type: 'boxes-collide', detail: `${Math.round(a.x)},${Math.round(a.y)} and ${Math.round(b.x)},${Math.round(b.y)}` })
  }
  // The same defect on the same text is one defect.
  const seen = new Set()
  return out.filter((d) => { const k = d.type + d.detail; if (seen.has(k)) return false; seen.add(k); return true })
}

/** A graph op draws one box per node and one arrow per edge: count them as such. */
const flat = (ops) => ops.flatMap((o) => (o.op === 'graph' ? [...(o.nodes ?? []).map(() => ({ op: 'box' })), ...(o.edges ?? []).map((e) => ({ op: 'arrow', label: e.label }))] : [o]))
const count = (ops, kind) => flat(ops).filter((o) => o.op === kind).length

/** Did it do the kind of thing that was asked? Returns the list of failed expectations. */
export function expectationFailures(c, run) {
  const e = c.expect ?? {}
  const last = run.turns.at(-1)
  const ops = last.ops
  const fails = []
  for (const [kind, [min, max]] of Object.entries(e.ops ?? {})) {
    const n = count(ops, kind)
    if (n < min || n > max) fails.push(`${kind} actions: ${n}, expected ${min === max ? min : `${min} to ${max}`}`)
  }
  if (e.anyOf && !e.anyOf.some((k) => count(ops, k) > 0)) fails.push(`none of: ${e.anyOf.join(', ')}`)
  const drawn = ops.filter((o) => o.op !== 'say' && o.op !== 'frame').length
  if (e.maxOps !== undefined && drawn > e.maxOps) fails.push(`${drawn} marks, expected at most ${e.maxOps}`)
  if (e.say && !ops.some((o) => o.op === 'say')) fails.push('did not answer aloud')
  if (e.noFrame && count(ops, 'frame') > 0 && !e.ops?.frame) fails.push('started a separate picture instead of working in place')
  const words = [...run.layout.filter((i) => i.kind === 'text').map((i) => i.text), ...run.layout.filter((i) => i.kind === 'arrow').map((i) => i.arrowLabel ?? ''), ...run.turns.flatMap((t) => t.ops.filter((o) => o.op === 'say' || o.op === 'arrow' || o.op === 'table').map((o) => o.text ?? o.label ?? [...(o.cols ?? []), ...(o.rows ?? []).flat()].join('\n')))]
  for (const re of e.text ?? []) if (!words.some((w) => w.split('\n').some((line) => re.test(line.trim())) || re.test(w))) fails.push(`nothing says ${re}`)
  if (e.keeps && run.turns.length > 1 && run.turns.at(-2).agentIds.some((id) => !run.layout.some((i) => i.id === id))) fails.push('earlier marks were removed')
  if (e.near === 'person') {
    const mine = run.layout.filter((i) => i.by !== 'agent')
    const made = run.layout.filter((i) => i.by === 'agent')
    if (mine.length && made.length) {
      const x0 = Math.min(...mine.map((i) => i.b.x)), y0 = Math.min(...mine.map((i) => i.b.y)), x1 = Math.max(...mine.map((i) => i.b.x + i.b.w)), y1 = Math.max(...mine.map((i) => i.b.y + i.b.h))
      const reach = 0.6 * Math.max(x1 - x0, y1 - y0)
      const far = made.filter((i) => i.b.x + i.b.w < x0 - reach || i.b.x > x1 + reach || i.b.y + i.b.h < y0 - reach || i.b.y > y1 + reach)
      if (far.length) fails.push(`${far.length} of ${made.length} new marks are away from the person's drawing`)
    } else if (!made.length) fails.push('nothing was drawn')
  }
  if (e.near === 'pointer' && last.pointer) {
    const made = run.layout.filter((i) => last.agentIds.includes(i.id) && !run.turns.at(-2)?.agentIds.includes(i.id))
    const d = Math.min(...made.map((i) => Math.hypot(i.b.x + i.b.w / 2 - last.pointer.x, i.b.y + i.b.h / 2 - last.pointer.y)))
    if (!(d < 220)) fails.push(`new mark is ${Math.round(d)} units from where the person pointed`)
  }
  if (e.interrupted) {
    const first = run.turns[0]
    if (first.status !== 'CANCELLED') fails.push(`the first turn was not cut off (${first.status})`)
    if (last.startedAfterMs !== undefined && last.firstMs !== null && last.firstMs > 6000) fails.push(`took ${last.firstMs} ms to respond after the interruption`)
  }
  if (!e.say && run.layout.filter((i) => i.by === 'agent').length === 0) fails.push('nothing was drawn')
  return fails
}
