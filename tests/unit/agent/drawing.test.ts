import { describe, expect, it } from 'vitest'
import { checkProposal, type Drawing } from '../../../shared/contracts.ts'
import { parseExpr } from '../../../shared/mathexpr.ts'
import { draftsBounds, drawingDrafts, smoothPath } from '../../../src/agent/drawing.ts'
import { M } from '../helpers.ts'

describe('plot expressions', () => {
  it('evaluates ordinary maths', () => {
    expect(parseExpr('2x^2 + 3')(2)).toBe(11)
    expect(parseExpr('sin(pi/2)')(0)).toBeCloseTo(1)
    expect(parseExpr('-x^2')(3)).toBe(-9)
    expect(parseExpr('sigmoid(0) + relu(-2)')(0)).toBe(0.5)
    expect(parseExpr('e^(x)')(1)).toBeCloseTo(Math.E)
  })
  it('refuses anything that is not maths', () => {
    for (const bad of ['alert(1)', 'x.constructor', 'process', 'x;1', '(x', 'x)', '', 'window.x']) expect(() => parseExpr(bad)).toThrow()
  })
})

describe('freeform drawings', () => {
  const base = { protocol: 1, intent: 'illustrate', anchorId: 'q', side: 'auto', blocks: [], links: [] }
  const ids = new Set(['q'])
  const drawing: Drawing = {
    space: 'local',
    shapes: [
      { type: 'path', points: [0, 100, 50, 0, 100, 100], smooth: true },
      { type: 'ellipse', x: 10, y: 10, w: 40, h: 30, fill: 'green' },
      { type: 'arrow', from: { x: 0, y: 120 }, to: { x: 100, y: 120 }, label: 'v' },
      { type: 'text', x: 0, y: 140, content: 'a label' },
      { type: 'plot', x: 0, y: 200, w: 200, h: 120, fn: 'x^2', xMin: -2, xMax: 2 },
    ],
  }
  it('validates: a drawing alone is a full answer; bad paths, plots and ids are rejected', () => {
    expect(checkProposal({ ...base, drawing }, ids).ok).toBe(true)
    const reason = (d: unknown) => { const c = checkProposal({ ...base, drawing: d }, ids); return c.ok ? 'ok' : c.reason }
    expect(reason({ space: 'local', shapes: [{ type: 'path', points: [0, 0, 1] }] })).toBe('schema')
    expect(reason({ space: 'local', shapes: [{ type: 'path', points: [0, 0, 1, 1, 2] }] })).toBe('odd path')
    expect(reason({ space: 'local', shapes: [{ type: 'plot', x: 0, y: 0, w: 10, h: 10, fn: 'evil()', xMin: 0, xMax: 1 }] })).toBe('plot fn')
    expect(reason({ space: 'local', shapes: [{ type: 'plot', x: 0, y: 0, w: 10, h: 10, fn: 'x', xMin: 1, xMax: 1 }] })).toBe('plot range')
    expect(reason({ space: 'local', shapes: [{ type: 'arrow', from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, toId: 'q' }] })).toBe('unresolved item')
    expect(reason({ space: 'world', shapes: [{ type: 'arrow', from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, toId: 'q' }] })).toBe('ok')
    expect(reason({ space: 'local', shapes: [{ type: 'text', x: 0, y: 0, content: '<script>x</script>' }] })).toBe('unsafe markup')
  })
  it('turns shapes into grouped board items, shifted as asked', () => {
    const d = drawingDrafts(drawing, 1000, 500)
    expect(new Set(d.map((x) => x.groupId)).size).toBe(1)
    const kinds = d.map((x) => x.kind)
    expect(kinds).toEqual(expect.arrayContaining(['ink', 'ellipse', 'arrow', 'text']))
    const b = draftsBounds(d, M)!
    expect(b.x).toBeGreaterThanOrEqual(990)
    expect(b.y).toBeGreaterThanOrEqual(490)
    const curve = d.find((x) => x.kind === 'ink' && x.points.length > 10)
    expect(curve, 'the plot curve is sampled').toBeTruthy()
  })
  it('smooths a few control points into a curve through them', () => {
    const pts = smoothPath([{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }])
    expect(pts.length).toBeGreaterThan(10)
    expect(pts[0]).toEqual({ x: 0, y: 0 })
    expect(pts.at(-1)).toEqual({ x: 100, y: 0 })
  })
})

describe('straight paths', () => {
  it('pins every corner so the smoothed stroke keeps it sharp', async () => {
    const { straightPath } = await import('../../../src/agent/drawing.ts')
    const tri = straightPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 80 }, { x: 0, y: 0 }])
    for (const c of [{ x: 100, y: 0 }, { x: 50, y: 80 }]) {
      const i = tri.findIndex((p) => p.x === c.x && p.y === c.y)
      expect(i).toBeGreaterThan(0)
      expect(Math.hypot(tri[i - 1]!.x - c.x, tri[i - 1]!.y - c.y)).toBeLessThan(2)
      expect(Math.hypot(tri[i + 1]!.x - c.x, tri[i + 1]!.y - c.y)).toBeLessThan(2)
    }
  })
})
