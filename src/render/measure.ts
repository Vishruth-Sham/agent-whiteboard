/**
 * DOM-backed Measurer. Measures with the real loaded fonts in an offscreen
 * element that shares ITEM_CSS with the board; results are cached by
 * source/style/width/font version.
 */
import { ink, tint } from './theme.ts'
import type { Measurer } from '../board/geometry.ts'
import type { TextItem } from '../board/types.ts'
import { textToHtml, escapeHtml } from './textHtml.ts'

let host: HTMLDivElement | null = null
let fontVersion = 0
const cache = new Map<string, { w: number; h: number }>()
const listeners = new Set<() => void>()

export const getFontVersion = () => fontVersion
export function onFontsChanged(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
export function bumpFonts(): void {
  fontVersion++
  cache.clear()
  for (const l of listeners) l()
}

function ensureHost(): HTMLDivElement {
  if (host?.isConnected) return host
  host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText = 'position:absolute;left:-100000px;top:0;width:0;height:0;overflow:visible;visibility:hidden;pointer-events:none;contain:layout style'
  document.body.appendChild(host)
  return host
}

type TextLike = Pick<TextItem, 'source' | 'format' | 'fontSize' | 'width' | 'role' | 'style'> & { align?: 'left' | 'center' }

export function textClass(it: TextLike): string {
  return `wb-text ${it.format}${it.style.fill ? ' filled' : ''}${it.align === 'center' ? ' center' : ''}`
}
export function textInlineStyle(it: TextLike): string {
  return `font-size:${it.fontSize}px;max-width:${it.width}px;color:${ink(it.style.ink)};${it.style.fill ? `background:${tint(it.style.fill)};` : ''}`
}
/** A zero-width space keeps an empty line measurable. */
export const textInnerHtml = (it: Pick<TextItem, 'source' | 'format'>) => textToHtml(it.source, it.format) || '&#8203;'

export const domMeasurer: Measurer = {
  text(it) {
    const key = `${it.format}|${it.fontSize}|${it.width}|${it.role ?? ''}|${it.style.fill ? 1 : 0}|${it.source}`
    const hit = cache.get(key)
    if (hit) return hit
    const h = ensureHost()
    const el = document.createElement('div')
    el.className = textClass(it)
    el.style.cssText = textInlineStyle(it)
    if (it.role) el.dataset.role = it.role
    el.innerHTML = textInnerHtml(it)
    h.appendChild(el)
    const r = el.getBoundingClientRect()
    // Wide formulas can overflow max-width; report what is actually painted.
    const out = { w: Math.max(r.width, it.format === 'math' ? el.scrollWidth : 0, 4), h: Math.max(r.height, 4) }
    h.removeChild(el)
    if (cache.size > 5000) cache.clear()
    cache.set(key, out)
    return out
  },
  label(text) {
    const key = `L|${text}`
    const hit = cache.get(key)
    if (hit) return hit
    const h = ensureHost()
    const el = document.createElement('div')
    el.className = 'wb-label'
    el.innerHTML = escapeHtml(text)
    h.appendChild(el)
    const r = el.getBoundingClientRect()
    const out = { w: r.width, h: r.height }
    h.removeChild(el)
    cache.set(key, out)
    return out
  },
}

/** Deterministic stand-in for tests that have no fonts. */
export const fakeMeasurer: Measurer = {
  text(it) {
    const cw = it.fontSize * 0.5, lh = it.fontSize * 1.36
    const padX = it.style.fill ? 24 : 0, padY = it.style.fill ? 16 : 0
    const inner = Math.max(it.width - padX, cw)
    let lines = 0, widest = 0
    for (const line of it.source.split('\n')) {
      const w = line.length * cw
      if (it.format === 'math') { lines += 1; widest = Math.max(widest, w); continue }
      lines += Math.max(1, Math.ceil(w / inner))
      widest = Math.max(widest, Math.min(w, inner))
    }
    const extra = it.role === 'assumption' || it.role === 'correction' ? 16 : 0
    return { w: Math.max(widest, cw) + padX, h: lines * lh + padY + extra }
  },
  label: (t) => ({ w: t.length * 7 + 10, h: 20 }),
}
