import { describe, expect, it } from 'vitest'
import { MAX_ZOOM, MIN_ZOOM, hitItem, hitTest, isLoop, itemTouchesRect, normRect, simplify, toScreen, toWorld, zoomAt, type Camera } from '../../../src/board/geometry.ts'
import type { Point } from '../../../src/board/types.ts'
import { M, arrow, bound, boardOf, box, circle, ellipse, filled, ink, line, pt, rng, text } from '../helpers.ts'

describe('camera', () => {
  const cams: Camera[] = [
    { pan: { x: 0, y: 0 }, zoom: 1 },
    { pan: { x: -1234.5, y: 987.25 }, zoom: 0.37 },
    { pan: { x: 40000.125, y: -30000.5 }, zoom: 5.9 },
    { pan: { x: -0.3, y: 0.7 }, zoom: 0.1 },
    { pan: { x: 311, y: -17 }, zoom: 1.2345678 },
  ]
  const pts: Point[] = [{ x: 0, y: 0 }, { x: -5000.25, y: 3333.333 }, { x: 12345.678, y: -0.001 }, { x: -0.5, y: -99999.9 }]

  it('world -> screen -> world round trips within 0.001 world units', () => {
    for (const c of cams)
      for (const p of pts) {
        const back = toWorld(c, toScreen(c, p))
        expect(Math.abs(back.x - p.x)).toBeLessThan(0.001)
        expect(Math.abs(back.y - p.y)).toBeLessThan(0.001)
      }
  })
  it('screen -> world -> screen round trips too', () => {
    for (const c of cams)
      for (const p of pts) {
        const back = toScreen(c, toWorld(c, p))
        expect(Math.abs(back.x - p.x) / c.zoom).toBeLessThan(0.001)
        expect(Math.abs(back.y - p.y) / c.zoom).toBeLessThan(0.001)
      }
  })
  it('seeded random cameras and points round trip', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed)
      const c = { pan: { x: (r() - 0.5) * 2e5, y: (r() - 0.5) * 2e5 }, zoom: MIN_ZOOM + r() * (MAX_ZOOM - MIN_ZOOM) }
      const p = { x: (r() - 0.5) * 2e5, y: (r() - 0.5) * 2e5 }
      const back = toWorld(c, toScreen(c, p))
      expect(Math.hypot(back.x - p.x, back.y - p.y), `seed ${seed}`).toBeLessThan(0.001)
    }
  })

  it('zoomAt keeps the world point under the cursor fixed across repeated zooms', () => {
    let c: Camera = { pan: { x: -420.5, y: 133.25 }, zoom: 0.8 }
    const cursor = { x: 611.3, y: 207.9 }
    const anchor = toWorld(c, cursor)
    for (const f of [1.1, 1.1, 1.25, 0.9, 0.5, 0.5, 1.7, 1.03, 0.97, 2, 2, 0.25]) {
      c = zoomAt(c, cursor, f)
      const now = toWorld(c, cursor)
      expect(Math.abs(now.x - anchor.x)).toBeLessThan(0.001)
      expect(Math.abs(now.y - anchor.y)).toBeLessThan(0.001)
      const s = toScreen(c, anchor)
      expect(Math.abs(s.x - cursor.x)).toBeLessThan(0.001)
      expect(Math.abs(s.y - cursor.y)).toBeLessThan(0.001)
    }
  })
  it('the anchor also holds while zoom is pinned at a clamp', () => {
    let c: Camera = { pan: { x: 50, y: -75 }, zoom: 1 }
    const cursor = { x: 900, y: 40 }
    const anchor = toWorld(c, cursor)
    for (let i = 0; i < 12; i++) c = zoomAt(c, cursor, 3)
    expect(c.zoom).toBe(MAX_ZOOM)
    expect(Math.hypot(toWorld(c, cursor).x - anchor.x, toWorld(c, cursor).y - anchor.y)).toBeLessThan(0.001)
    for (let i = 0; i < 20; i++) c = zoomAt(c, cursor, 0.2)
    expect(c.zoom).toBe(MIN_ZOOM)
    expect(Math.hypot(toWorld(c, cursor).x - anchor.x, toWorld(c, cursor).y - anchor.y)).toBeLessThan(0.001)
  })
  it('zoom is clamped to [0.1, 6]', () => {
    expect(MIN_ZOOM).toBe(0.1)
    expect(MAX_ZOOM).toBe(6)
    const c: Camera = { pan: { x: 0, y: 0 }, zoom: 1 }
    expect(zoomAt(c, { x: 0, y: 0 }, 1000).zoom).toBe(6)
    expect(zoomAt(c, { x: 0, y: 0 }, 0.0001).zoom).toBe(0.1)
    expect(zoomAt(c, { x: 3, y: 4 }, 2).zoom).toBe(2)
  })
})

describe('hit testing', () => {
  it('returns the topmost of overlapping vector items', () => {
    const b = boardOf([box('under', 0, 0, 100, 100, filled), box('over', 50, 50, 100, 100, filled)])
    expect(hitTest(b, { x: 75, y: 75 }, 4, M)).toBe('over')
    expect(hitTest(b, { x: 20, y: 20 }, 4, M)).toBe('under')
    expect(hitTest(b, { x: 140, y: 140 }, 4, M)).toBe('over')
    expect(hitTest(b, { x: 300, y: 300 }, 4, M)).toBeNull()
    const flipped = { ...b, order: ['over', 'under'] }
    expect(hitTest(flipped, { x: 75, y: 75 }, 4, M)).toBe('under')
  })
  it('topmost of two overlapping texts wins', () => {
    const b = boardOf([text('t1', 0, 0, 'hello world'), text('t2', 20, 5, 'second')])
    expect(hitTest(b, { x: 30, y: 12 }, 4, M)).toBe('t2')
    expect(hitTest(b, { x: 5, y: 12 }, 4, M)).toBe('t1')
  })
  it('text sits above vector marks regardless of z-order', () => {
    const b = boardOf([text('label', 20, 20, 'hello'), box('cover', 0, 0, 200, 200, filled)])
    expect(b.order).toEqual(['label', 'cover'])
    expect(hitTest(b, { x: 30, y: 30 }, 4, M)).toBe('label')
    expect(hitTest(b, { x: 150, y: 150 }, 4, M)).toBe('cover')
  })
  it('a hollow rect or ellipse lets you click text inside it', () => {
    const b = boardOf([text('inR', 60, 80, 'inside'), box('frame', 0, 0, 200, 200), text('inE', 560, 85, 'inside'), ellipse('ring', 500, 0, 200, 200)])
    expect(hitTest(b, { x: 70, y: 90 }, 4, M)).toBe('inR')
    expect(hitTest(b, { x: 570, y: 95 }, 4, M)).toBe('inE')
    // empty interior of a hollow outline is not a hit at all
    expect(hitTest(b, { x: 100, y: 40 }, 4, M)).toBeNull()
    expect(hitTest(b, { x: 600, y: 40 }, 4, M)).toBeNull()
    // but the stroke is, from either side, within tolerance
    expect(hitTest(b, { x: 2, y: 100 }, 4, M)).toBe('frame')
    expect(hitTest(b, { x: -3, y: 100 }, 4, M)).toBe('frame')
    expect(hitTest(b, { x: -6, y: 100 }, 4, M)).toBeNull()
    expect(hitTest(b, { x: 502, y: 100 }, 4, M)).toBe('ring')
    expect(hitTest(b, { x: 600, y: 198 }, 4, M)).toBe('ring')
    // the bounding-box corner of an ellipse is outside the ellipse
    expect(hitTest(b, { x: 505, y: 5 }, 4, M)).toBeNull()
  })
  it('filled shapes hit anywhere inside', () => {
    const b = boardOf([box('r', 0, 0, 200, 200, filled), ellipse('e', 500, 0, 200, 100, filled)])
    expect(hitTest(b, { x: 100, y: 100 }, 4, M)).toBe('r')
    expect(hitTest(b, { x: 600, y: 50 }, 4, M)).toBe('e')
    expect(hitTest(b, { x: 503, y: 3 }, 4, M)).toBeNull()
  })
  it('a hollow shape smaller than the tolerance is still clickable', () => {
    const b = boardOf([box('tiny', 0, 0, 6, 6)])
    expect(hitTest(b, { x: 3, y: 3 }, 4, M)).toBe('tiny')
  })
  it('arrow hit tolerance: tol plus half the stroke, in world units', () => {
    const b = boardOf([arrow('a', pt(0, 0), pt(100, 0))])
    const a = b.items.a!
    const half = a.style.strokeWidth / 2
    expect(hitItem(a, { x: 50, y: 6 + half - 0.01 }, 6, b, M)).toBe(true)
    expect(hitItem(a, { x: 50, y: 6 + half + 0.01 }, 6, b, M)).toBe(false)
    expect(hitItem(a, { x: 50, y: -6 }, 6, b, M)).toBe(true)
    expect(hitItem(a, { x: 104, y: 0 }, 6, b, M)).toBe(true)
    expect(hitItem(a, { x: 110, y: 0 }, 6, b, M)).toBe(false)
    // zoomed in: the same 6 px is 1 world unit
    expect(hitItem(a, { x: 50, y: 3 }, 1, b, M)).toBe(false)
  })
  it('an arrow with bends is hit along every segment and on its label', () => {
    const b = boardOf([arrow('a', pt(0, 0), pt(100, 100), { bends: [{ x: 100, y: 0 }], label: 'because' })])
    expect(hitTest(b, { x: 100, y: 50 }, 4, M)).toBe('a')
    expect(hitTest(b, { x: 50, y: 50 }, 4, M)).toBeNull()
    // label box is centred on the longest segment's midpoint: 59 x 20 around (50, 0)
    expect(hitTest(b, { x: 25, y: -8 }, 1, M)).toBe('a')
  })
  it('a bound arrow is hit on the clipped segment between its targets', () => {
    const b = boardOf([box('l', 0, 0, 100, 100), box('r', 300, 0, 100, 100), arrow('a', bound('l'), bound('r'))])
    expect(hitTest(b, { x: 200, y: 50 }, 4, M)).toBe('a')
    expect(hitTest(b, { x: 50, y: 50 }, 4, M)).toBeNull() // not through the hollow box interior
  })
  it('ink is hit near the stroke only', () => {
    const b = boardOf([ink('s', circle(0, 0, 100))])
    expect(hitTest(b, { x: 100, y: 0 }, 4, M)).toBe('s')
    expect(hitTest(b, { x: 0, y: 0 }, 4, M)).toBeNull()
    expect(hitTest(boardOf([ink('dot', [{ x: 5, y: 5 }])]), { x: 7, y: 6 }, 4, M)).toBe('dot')
  })
  it('negative coordinates behave the same', () => {
    const b = boardOf([box('r', -500, -400, 100, 50, filled), text('t', -900, -900, 'far')])
    expect(hitTest(b, { x: -450, y: -375 }, 4, M)).toBe('r')
    expect(hitTest(b, { x: -895, y: -890 }, 4, M)).toBe('t')
  })

  it('a marquee dragged in any direction normalises to the same rect', () => {
    const want = { x: -50, y: -80, w: 150, h: 100 }
    expect(normRect({ x: -50, y: -80 }, { x: 100, y: 20 })).toEqual(want)
    expect(normRect({ x: 100, y: 20 }, { x: -50, y: -80 })).toEqual(want)
    expect(normRect({ x: 100, y: -80 }, { x: -50, y: 20 })).toEqual(want)
    expect(normRect({ x: -50, y: 20 }, { x: 100, y: -80 })).toEqual(want)
    const b = boardOf([box('in', 0, -40, 20, 20), box('out', 400, 400, 20, 20)])
    const hit = (r: typeof want) => b.order.filter((id) => itemTouchesRect(b.items[id]!, r, b, M))
    expect(hit(normRect({ x: 100, y: 20 }, { x: -50, y: -80 }))).toEqual(['in'])
  })
  it('itemTouchesRect: hollow frames only count along their stroke', () => {
    const b = boardOf([box('frame', 0, 0, 1000, 1000), ellipse('ring', 2000, 0, 1000, 1000), box('solid', 0, 2000, 1000, 1000, filled), ellipse('disc', 2000, 2000, 1000, 1000, filled)])
    const inner = { x: 400, y: 400, w: 100, h: 100 }
    expect(itemTouchesRect(b.items.frame!, inner, b, M)).toBe(false)
    expect(itemTouchesRect(b.items.frame!, { x: -20, y: 400, w: 100, h: 100 }, b, M)).toBe(true)
    expect(itemTouchesRect(b.items.frame!, { x: 950, y: 950, w: 100, h: 100 }, b, M)).toBe(true)
    expect(itemTouchesRect(b.items.frame!, { x: 1200, y: 400, w: 100, h: 100 }, b, M)).toBe(false)
    expect(itemTouchesRect(b.items.ring!, { x: 2400, y: 400, w: 100, h: 100 }, b, M)).toBe(false)
    expect(itemTouchesRect(b.items.ring!, { x: 1980, y: 450, w: 100, h: 100 }, b, M)).toBe(true)
    expect(itemTouchesRect(b.items.solid!, { x: 400, y: 2400, w: 100, h: 100 }, b, M)).toBe(true)
    expect(itemTouchesRect(b.items.disc!, { x: 2400, y: 2400, w: 100, h: 100 }, b, M)).toBe(true)
    // the corner of an ellipse's bounding box is outside the ellipse, filled or not
    expect(itemTouchesRect(b.items.ring!, { x: 2010, y: 10, w: 60, h: 60 }, b, M)).toBe(false)
    expect(itemTouchesRect(b.items.disc!, { x: 2930, y: 2930, w: 60, h: 60 }, b, M)).toBe(false)
    expect(itemTouchesRect(b.items.disc!, { x: 2010, y: 2010, w: 200, h: 200 }, b, M)).toBe(true)
    expect(itemTouchesRect(b.items.ring!, { x: 2010, y: 10, w: 200, h: 200 }, b, M)).toBe(true)
    expect(itemTouchesRect(b.items.ring!, { x: 1900, y: -100, w: 1200, h: 1200 }, b, M)).toBe(true)
    // a rect that swallows the whole frame touches it
    expect(itemTouchesRect(b.items.frame!, { x: -50, y: -50, w: 1100, h: 1100 }, b, M)).toBe(true)
  })
  it('itemTouchesRect: ink and arrows use their segments, not their bounding box', () => {
    const b = boardOf([arrow('diag', pt(0, 0), pt(1000, 1000)), ink('loop', circle(3000, 500, 400))])
    expect(itemTouchesRect(b.items.diag!, { x: 700, y: 100, w: 100, h: 100 }, b, M)).toBe(false)
    expect(itemTouchesRect(b.items.diag!, { x: 450, y: 450, w: 100, h: 100 }, b, M)).toBe(true)
    expect(itemTouchesRect(b.items.loop!, { x: 2950, y: 450, w: 100, h: 100 }, b, M)).toBe(false)
    expect(itemTouchesRect(b.items.loop!, { x: 3350, y: 450, w: 100, h: 100 }, b, M)).toBe(true)
  })
})

describe('ink', () => {
  it('simplify keeps a tap', () => {
    expect(simplify([{ x: 3, y: 4 }], 0.75)).toEqual([{ x: 3, y: 4 }])
    expect(simplify([{ x: 3, y: 4 }, { x: 3, y: 4 }], 0.75)).toEqual([{ x: 3, y: 4 }, { x: 3, y: 4 }])
    const jitter = [{ x: 3, y: 4 }, { x: 3.1, y: 4 }, { x: 3.1, y: 4.1 }, { x: 3, y: 4.05 }]
    const s = simplify(jitter, 0.75)
    expect(s.length).toBeGreaterThanOrEqual(1)
    expect(s[0]).toEqual(jitter[0])
    expect(s[s.length - 1]).toEqual(jitter[3])
  })
  it('simplify keeps endpoints and drops collinear points', () => {
    const pts = line(-50, -20, 150, 80, 40)
    const s = simplify(pts, 0.75)
    expect(s).toEqual([pts[0], pts[40]])
    const input = pts.map((p) => ({ ...p }))
    simplify(input, 0.75)
    expect(input).toEqual(pts) // not mutated
  })
  it('simplify keeps a loop a loop', () => {
    const pts = circle(100, -100, 60, 60, 120)
    const s = simplify(pts, 0.75)
    expect(s.length).toBeLessThan(pts.length)
    expect(s.length).toBeGreaterThan(8)
    expect(s[0]).toEqual(pts[0])
    expect(s[s.length - 1]).toEqual(pts[120])
    expect(isLoop(s)).toBe(true)
    // the outline keeps its extent
    const xs = s.map((p) => p.x), ys = s.map((p) => p.y)
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(118)
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(118)
  })
  it('simplify keeps a small hook at the end of a stroke', () => {
    // a long stem, then a 4-unit hook back up: the corner and the tip both survive
    const pts = [...line(0, 0, 0, 100, 25), { x: 2, y: 101 }, { x: 4, y: 99 }, { x: 5, y: 96 }]
    const s = simplify(pts, 0.75)
    expect(s[0]).toEqual({ x: 0, y: 0 })
    expect(s[s.length - 1]).toEqual({ x: 5, y: 96 })
    expect(s.length).toBeGreaterThanOrEqual(3)
    expect(s.some((p) => p.y >= 100)).toBe(true)
  })

  it('isLoop: round and flat closed loops', () => {
    expect(isLoop(circle(0, 0, 60))).toBe(true)
    expect(isLoop(circle(-400, 250, 150, 12, 60))).toBe(true) // flat
    expect(isLoop(circle(0, 0, 14, 90, 60))).toBe(true) // tall
    expect(isLoop(circle(0, 0, 60, 60, 44, 1.06))).toBe(true) // overshoots its start a little
    expect(isLoop(circle(0, 0, 60, 60, 40, 0.94))).toBe(true) // stops just short
  })
  it('isLoop: a line, a tap and a question-mark hook are not loops', () => {
    expect(isLoop(line(0, 0, 200, 10, 30))).toBe(false)
    expect(isLoop(line(0, 0, 200, 0, 30))).toBe(false)
    expect(isLoop([{ x: 1, y: 1 }])).toBe(false)
    expect(isLoop([{ x: 1, y: 1 }, { x: 1.2, y: 1.1 }, { x: 1, y: 1 }, { x: 1.1, y: 1 }, { x: 1, y: 1.2 }, { x: 1, y: 1 }, { x: 1, y: 1 }])).toBe(false)
    // "?": an arc over the top that curls to the middle, then a stem straight down
    const arc = Array.from({ length: 21 }, (_, i) => {
      const a = Math.PI + (i / 20) * Math.PI * 1.5 // from the left, over the top, down to the bottom of the bowl
      return { x: 20 + 20 * Math.cos(a), y: 20 + 20 * Math.sin(a) }
    })
    const hook = [...arc, ...line(20, 42, 20, 80, 12)]
    expect(isLoop(hook)).toBe(false)
    expect(isLoop(simplify(hook, 0.75))).toBe(false)
    expect(isLoop(line(0, 0, 100, 0, 3))).toBe(false) // too few points
    // a "C" does not come back to its start
    expect(isLoop(circle(0, 0, 60, 60, 40, 0.6))).toBe(false)
  })
})
