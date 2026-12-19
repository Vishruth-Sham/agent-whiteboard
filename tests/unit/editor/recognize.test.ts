// Cases adapted from Excalidraw's recognizeShape.test.ts (MIT), for the ported recognizer.
import { describe, expect, it } from 'vitest'
import { recognize } from '../../../src/editor/recognize.ts'

type P = [number, number]
let seed = 1
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed / 2147483648 - 0.5
}
const sketch = (points: readonly P[], { angle = 0, scale = 1, noise = 0 } = {}) =>
  points.map(([x, y]) => {
    const nx = x * scale + random() * noise, ny = y * scale + random() * noise
    return { x: nx * Math.cos(angle) - ny * Math.sin(angle) + 600, y: nx * Math.sin(angle) + ny * Math.cos(angle) + 600 }
  })
const edge = (from: P, to: P, steps: number): P[] => Array.from({ length: steps }, (_, i) => [from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps])
const outline = (c: P[]): P[] => [...c.flatMap((p, i) => edge(p, c[(i + 1) % 4]!, 18)), c[0]!]
const rectangle = (w: number, h: number) => outline([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]])
const diamond = (w: number, h: number) => outline([[0, -h / 2], [w / 2, 0], [0, h / 2], [-w / 2, 0]])
const ellipse = (rx: number, ry: number): P[] => {
  const out: P[] = []
  for (let a = 0; a <= Math.PI * 2 + 0.05; a += 0.1) out.push([Math.cos(a) * rx, Math.sin(a) * ry])
  return out
}
const line = (len: number) => edge([-len / 2, 0], [len / 2, 0], 40)
const arrow = (len: number, head: number): P[] => {
  const tip: P = [len / 2, 0]
  const arm = (side: number): P => [tip[0] - len * head * Math.cos(Math.PI / 6), -side * len * head * Math.sin(Math.PI / 6)]
  return [...edge([-len / 2, 0], tip, 24), ...edge(tip, arm(1), 8), ...edge(arm(1), tip, 8), ...edge(tip, arm(-1), 8)]
}
const type = (pts: { x: number; y: number }[], zoom = 1) => recognize(pts, zoom).type

describe('recognize (shape pen)', () => {
  const RIGHT = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]
  const ANY = [0, 0.3, Math.PI / 4, 1.2, Math.PI / 2, 2.5, 4.7]
  const cases: Array<[string, P[], number[], string]> = [
    ['a square', rectangle(200, 200), RIGHT, 'rect'],
    ['a wide rectangle', rectangle(300, 150), RIGHT, 'rect'],
    ['a diamond', diamond(200, 200), RIGHT, 'diamond'],
    ['a circle', ellipse(100, 100), ANY, 'ellipse'],
    ['an ellipse', ellipse(150, 75), ANY, 'ellipse'],
    ['a line', line(300), ANY, 'line'],
    ['an arrow', arrow(300, 0.3), ANY, 'arrow'],
  ]
  it.each(cases)('recognizes %s wherever, however big and however turned', (_n, pts, angles, want) => {
    for (const angle of angles) for (const scale of [0.5, 1, 2]) for (const noise of [0, 3]) expect({ angle, scale, noise, t: type(sketch(pts, { angle, scale, noise })) }).toEqual({ angle, scale, noise, t: want })
  })
  it('keeps bent strokes and scribbles as ink', () => {
    expect(type(sketch([...edge([0, 0], [0, 150], 20), ...edge([0, 150], [150, 150], 20)], { noise: 2 }))).toBe('none')
    expect(type(sketch([...edge([0, 60], [60, 120], 12), ...edge([60, 120], [200, 0], 24)], { noise: 2 }))).toBe('none')
    expect(type(sketch(Array.from({ length: 60 }, (_, i): P => [i * 4 - 120, Math.sin(i / 2) * 70 + random() * 20])))).toBe('none')
  })
  it('gates on screen size, so zoom decides what is too small', () => {
    expect(type(sketch(ellipse(8, 8)))).toBe('none')
    expect(type(sketch(ellipse(8, 8)), 10)).toBe('ellipse')
  })
  it('gives the box of a rectangle and the ends of an arrow', () => {
    const r = recognize(sketch(rectangle(200, 100)))
    expect(r.type === 'rect' && Math.round(r.box.w)).toBe(200)
    const a = recognize(sketch(arrow(300, 0.3)))
    expect(a.type === 'arrow' && [Math.round(a.from.x), Math.round(a.to.x)]).toEqual([450, 750])
  })
})
