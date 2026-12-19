import { describe, expect, it } from 'vitest'
import { freehandPath, seedOf, sketchArrow, sketchRect, straightCorners } from '../../../src/render/sketch.ts'

describe('hand-drawn rendering', () => {
  it('draws the same wobble for the same item every time, and a different one for another', () => {
    const b = { x: 0, y: 0, w: 160, h: 60 }
    const p = { stroke: '#234D86', width: 1.8 }
    expect(sketchRect('a', b, p)).toBe(sketchRect('a', b, p))
    expect(sketchRect('a', b, p)).not.toBe(sketchRect('b', b, p))
    expect(seedOf('x')).toBeGreaterThan(0)
  })
  it('keeps an arrow stable while it is redrawn', () => {
    const pts = [{ x: 0, y: 0 }, { x: 200, y: 0 }]
    expect(sketchArrow('ar', pts, 'M190 -5L200 0L190 5', { stroke: '#000000', width: 2 })).toBe(sketchArrow('ar', pts, 'M190 -5L200 0L190 5', { stroke: '#000000', width: 2 }))
  })
  it('finds the corners of a pinned straight polyline and rejects a sampled curve', () => {
    const pinned = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 99, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 1 }, { x: 100, y: 99 }, { x: 100, y: 100 }]
    expect(straightCorners(pinned)).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }])
    const curve = Array.from({ length: 40 }, (_, i) => ({ x: i * 5, y: Math.sin(i / 4) * 40 }))
    expect(straightCorners(curve)).toBeNull()
  })
  it('turns a pen stroke into a closed outline', () => {
    const d = freehandPath(Array.from({ length: 20 }, (_, i) => ({ x: i * 6, y: Math.sin(i / 3) * 10 })), 2.2)
    expect(d.startsWith('M') && d.endsWith('Z')).toBe(true)
  })
})
