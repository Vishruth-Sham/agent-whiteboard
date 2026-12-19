import { describe, expect, it } from 'vitest'
import { checkProposal } from '../../../shared/contracts.ts'
import { InkError, paletteOf, runInkProgram, samplePath } from '../../../server/inkProgram.ts'

describe('Ink programs', () => {
  it('runs a program and flattens it into a valid local drawing', async () => {
    const d = await runInkProgram(`
      const s = circle(30).at(60,60).fill('#ffd54f')
      for (let i = 0; i < 8; i++) line(polar(s.center,40,i*45), polar(s.center,56,i*45)).stroke('orange',2)
      text('Sun',16).below(s,24)
      bezier([0,200],[60,260],[120,200]).stroke('red')
      rect(80,40).at(300,60).rotate(30)
      arc([300,200],40,0,180)`)
    expect(d.space).toBe('local')
    const kinds = d.shapes.map((s) => s.type)
    expect(kinds.filter((k) => k === 'path').length).toBeGreaterThanOrEqual(8 + 3)
    expect(kinds).toContain('ellipse')
    expect(d.shapes.find((s) => s.type === 'text')).toMatchObject({ content: 'Sun', color: 'blue' })
    const sun = d.shapes.find((s) => s.type === 'ellipse')!
    expect(sun).toMatchObject({ fill: 'orange' })
    const check = checkProposal({ protocol: 1, intent: 'illustrate', anchorId: 'q', side: 'auto', blocks: [], links: [], drawing: d }, new Set(['q']))
    expect(check.ok).toBe(true)
  })
  it('reports program errors, sandbox limits and empty programs as InkError', async () => {
    await expect(runInkProgram('circle(')).rejects.toBeInstanceOf(InkError)
    await expect(runInkProgram('while(true){}')).rejects.toBeInstanceOf(InkError)
    await expect(runInkProgram('const x = 1')).rejects.toThrow(/nothing/)
    await expect(runInkProgram('require("fs")')).rejects.toBeInstanceOf(InkError)
  })
  it('snaps colours to the board palette', () => {
    expect(paletteOf('#202634')).toBe('blue')
    expect(paletteOf('red')).toBe('red')
    expect(paletteOf('#2e7d32')).toBe('green')
    expect(paletteOf('#ffffff')).toBeUndefined()
    expect(paletteOf('none')).toBeUndefined()
    expect(paletteOf('#ff9800')).toBe('orange')
    expect(paletteOf('black')).toBe('black')
    expect(paletteOf('#111827')).toBe('black')
    expect(paletteOf('#333')).toBe('black')
    expect(paletteOf('gray')).toBe('gray')
    expect(paletteOf('#64748b')).toBe('gray')
    expect(paletteOf('#1565c0')).toBe('blue')
    expect(paletteOf('#7b1fa2')).toBe('purple')
    expect(paletteOf('#fbc02d')).toBe('orange')
    expect(paletteOf('teal')).toBe('green')
  })
  it('samples curves, arcs and subpaths', () => {
    const sp = samplePath('M0 0 L10 0 Z M20 20 Q30 40 40 20 A10 10 0 0 1 60 20')
    expect(sp).toHaveLength(2)
    expect(sp[0]!.closed).toBe(true)
    expect(sp[1]!.pts.length).toBeGreaterThan(12)
    expect(sp[1]!.pts.at(-1)!.x).toBeCloseTo(60)
  })
})

describe('Ink layout check', () => {
  it('flags overlapping labels and half-covered boxes, and passes a clean layout', async () => {
    const { runInk } = await import('../../../server/inkProgram.ts')
    const bad = await runInk(`rect(120,50).at(100,100); text('Embeddings').at(100,100); rect(120,50).at(180,100); text('Attention').at(150,100)`)
    expect(bad.issues.some((i) => /overlaps text "Attention"/.test(i))).toBe(true)
    expect(bad.issues.some((i) => /rect .* overlaps rect/.test(i))).toBe(true)
    const good = await runInk(`const a=rect(140,50).at(100,100); text('Embeddings').centerIn(a); const b=rect(140,50).rightOf(a,40); text('Attention').centerIn(b); const f=rect(400,120).at(170,100)`)
    expect(good.issues).toEqual([])
  })
})

describe('lines through labels', () => {
  it('flags a line drawn through text but not one ending beside it', async () => {
    const { runInk } = await import('../../../server/inkProgram.ts')
    const through = await runInk(`text('Residual + norm after each sublayer', 14).at(200,100); line([200,40],[200,160])`)
    expect(through.issues.some((i) => /runs through text "Residual/.test(i))).toBe(true)
    const beside = await runInk(`const t=text('Output', 14).at(200,100); line([200,40],[200,t.top.y-4])`)
    expect(beside.issues).toEqual([])
  })
})
