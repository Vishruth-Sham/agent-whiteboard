/**
 * Model-only crop renderer (brief §6.4). Builds a standalone SVG from the same
 * vector strings, text HTML and CSS as the live board, embeds the bundled fonts
 * as data URIs, and rasterises it to PNG. No chrome, live grid, selection, cursors
 * or off-list items can appear because only the given ids are drawn. By default it
 * adds model-only spatial aids (labelled coordinate grid, ID tags); pass annotate:false
 * for a pristine picture.
 */
import { withTheme } from './theme.ts'
import katexCss from 'katex/dist/katex.min.css?raw'
import { EXCALIFONT_FACES } from '../assets/fonts/excalifont/ranges.ts'
import { LIMITS, type Crop } from '../../shared/contracts.ts'
import { arrowLabelBox, arrowPoints, boundsOf, intersects, textBounds, type Measurer } from '../board/geometry.ts'
import type { Board, Id, Rect } from '../board/types.ts'
import { domMeasurer, textClass, textInlineStyle, textInnerHtml } from './measure.ts'
import { ITEM_CSS, SURFACE } from './styles.ts'
import { itemSvg } from './svg.ts'
import { escapeHtml } from './textHtml.ts'

const katexFonts = import.meta.glob('../../node_modules/katex/dist/fonts/*.woff2', { query: '?url', import: 'default', eager: true }) as Record<string, string>
const sansFonts = import.meta.glob('../../node_modules/@fontsource-variable/source-sans-3/files/source-sans-3-{latin,greek}-wght-normal.woff2', { query: '?url', import: 'default', eager: true }) as Record<string, string>

async function dataUri(url: string): Promise<string> {
  const buf = new Uint8Array(await (await fetch(url)).arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return `data:font/woff2;base64,${btoa(bin)}`
}

let embeddedCss: Promise<string> | null = null
/** ITEM_CSS + KaTeX CSS with every bundled font inlined. Built once per session. */
export function getEmbeddedCss(): Promise<string> {
  embeddedCss ??= (async () => {
    const faces: string[] = []
    for (const [path, url] of Object.entries(sansFonts)) {
      const range = path.includes('greek') ? 'U+0370-0377,U+037A-037F,U+0384-038A,U+038C,U+038E-03A1,U+03A3-03FF' : 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
      faces.push(`@font-face{font-family:'Source Sans 3 Variable';font-style:normal;font-weight:200 900;src:url(${await dataUri(url)}) format('woff2-variations');unicode-range:${range}}`)
    }
    for (const f of EXCALIFONT_FACES) faces.push(`@font-face{font-family:'Excalifont';font-style:normal;font-weight:400;src:url(${await dataUri(f.url)}) format('woff2');unicode-range:${f.range}}`)
    for (const [path, url] of Object.entries(katexFonts)) {
      const m = /(KaTeX_[A-Za-z0-9]+)-(Regular|Bold|Italic|BoldItalic)\.woff2$/.exec(path)
      if (!m) continue
      const weight = m[2]!.startsWith('Bold') ? 700 : 400
      const style = m[2]!.endsWith('Italic') ? 'italic' : 'normal'
      faces.push(`@font-face{font-family:${m[1]};font-style:${style};font-weight:${weight};src:url(${await dataUri(url)}) format('woff2')}`)
    }
    return faces.join('\n') + katexCss.replace(/@font-face\{[^}]*\}/g, '') + ITEM_CSS
  })().catch((e) => {
    embeddedCss = null
    throw e
  })
  return embeddedCss
}

/** Pixel size for a world rect: 2 px per unit when small, scaled down to the long-edge budget. */
export function cropSize(world: Rect, scaleCap = 2, longEdge: number = LIMITS.cropLongEdge): { width: number; height: number; scale: number } {
  const scale = Math.min(scaleCap, longEdge / Math.max(world.w, world.h, 1))
  return { width: Math.max(1, Math.round(world.w * scale)), height: Math.max(1, Math.round(world.h * scale)), scale }
}

/** A grid step giving 4-10 lines across the longer edge. */
export function gridStep(world: Rect): number {
  const long = Math.max(world.w, world.h)
  for (const s of [25, 50, 100, 200, 250, 500, 1000, 2000, 5000]) if (long / s <= 10) return s
  return 10000
}

/**
 * Spatial aids drawn for the model only: a faint labelled world-coordinate grid and a small
 * purple ID tag at each object's top-left, so the image can be tied to SCENE and to positions.
 */
export function annotationSvg(world: Rect, scale: number, tags: Array<{ id: Id; b: Rect }>): string {
  const px = (n: number) => n / scale // screen pixels -> world units
  const step = gridStep(world)
  const font = `font-family="'Source Sans 3 Variable',Arial,sans-serif" font-size="${px(11)}"`
  let lines = '', labels = ''
  for (let x = Math.ceil(world.x / step) * step; x <= world.x + world.w; x += step) {
    lines += `<line x1="${x}" y1="${world.y}" x2="${x}" y2="${world.y + world.h}"/>`
    labels += `<text x="${x + px(3)}" y="${world.y + px(11)}" fill="#3B5BDB" fill-opacity=".85" ${font}>x=${x}</text>`
  }
  for (let y = Math.ceil(world.y / step) * step; y <= world.y + world.h; y += step) {
    lines += `<line x1="${world.x}" y1="${y}" x2="${world.x + world.w}" y2="${y}"/>`
    labels += `<text x="${world.x + px(3)}" y="${y - px(3)}" fill="#3B5BDB" fill-opacity=".85" ${font}>y=${y}</text>`
  }
  let tagSvg = ''
  for (const t of tags) {
    const w = px(7 + t.id.length * 6.2), h = px(14)
    const x = Math.max(world.x, t.b.x - px(2))
    const y = t.b.y - h - px(2) >= world.y ? t.b.y - h - px(2) : t.b.y
    tagSvg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${px(3)}" fill="#F4EDFF" stroke="#8A3FFC" stroke-width="${px(0.8)}"/>` +
      `<text x="${x + px(3.5)}" y="${y + px(10.5)}" fill="#6A1FD0" font-family="ui-monospace,Menlo,monospace" font-size="${px(10)}">${escapeHtml(t.id)}</text>`
  }
  return `<g stroke="#3B7BF5" stroke-opacity=".16" stroke-width="${px(1)}">${lines}</g><g>${labels}</g><g>${tagSvg}</g>`
}

/** Always drawn on the light board: the model sees the same picture whatever the person's theme. */
export function buildCropSvg(board: Board, ids: Id[], world: Rect, size: { width: number; height: number }, css: string, m: Measurer = domMeasurer, outline?: Rect[], annotate = false): string {
  return withTheme('light', () => buildCropSvgNow(board, ids, world, size, css, m, outline, annotate))
}

function buildCropSvgNow(board: Board, ids: Id[], world: Rect, size: { width: number; height: number }, css: string, m: Measurer, outline: Rect[] | undefined, annotate: boolean): string {
  const idSet = new Set(ids)
  const tags: Array<{ id: Id; b: Rect }> = []
  let vectors = ''
  let html = ''
  for (const id of board.order) {
    const it = board.items[id]
    if (!it || !idSet.has(id)) continue
    const ib = boundsOf(it, board, m)
    if (!intersects(ib, world)) continue
    if (annotate) tags.push({ id, b: ib })
    if (it.kind === 'text') {
      const b = textBounds(it, m)
      html += `<div xmlns="http://www.w3.org/1999/xhtml" class="${textClass(it)}"${it.role ? ` data-role="${it.role}"` : ''} style="left:${b.x - world.x}px;top:${b.y - world.y}px;${textInlineStyle(it)}">${textInnerHtml(it)}</div>`
      continue
    }
    vectors += itemSvg(it, board, m)
    if (it.kind === 'arrow' && it.label) {
      const lb = arrowLabelBox(it, arrowPoints(it, board, m), m)
      if (lb) html += `<div xmlns="http://www.w3.org/1999/xhtml" class="wb-label" style="left:${lb.x - world.x}px;top:${lb.y - world.y}px;color:${it.style.ink}">${escapeHtml(it.label)}</div>`
    }
  }
  // Round-trip through the DOM so the HTML fragment is well-formed XML inside the SVG.
  const holder = document.createElement('div')
  holder.innerHTML = html
  const xhtml = Array.from(holder.children).map((c) => new XMLSerializer().serializeToString(c)).join('')
  const focus = (outline ?? []).map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="8" fill="none" stroke="#335FFF" stroke-opacity=".55" stroke-width="1" stroke-dasharray="5 4"/>`).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" viewBox="${world.x} ${world.y} ${world.w} ${world.h}">` +
    `<style><![CDATA[${css.replace(/\]\]>/g, '')}]]></style>` +
    `<rect x="${world.x}" y="${world.y}" width="${world.w}" height="${world.h}" fill="${SURFACE}"/>` +
    `<g>${vectors}</g>` +
    `<foreignObject x="${world.x}" y="${world.y}" width="${world.w}" height="${world.h}"><div xmlns="http://www.w3.org/1999/xhtml" style="position:relative;width:${world.w}px;height:${world.h}px;overflow:hidden">${xhtml}</div></foreignObject>` +
    `<g>${focus}</g>${annotate ? annotationSvg(world, size.width / world.w, tags) : ''}</svg>`
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('crop image failed to load'))
    img.src = src
  })
}

export async function svgToPng(svg: string, width: number, height: number): Promise<Uint8Array> {
  // A data: URL (not a blob: URL) keeps the canvas origin-clean when the SVG contains foreignObject.
  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
  // Embedded fonts decode asynchronously inside an SVG image; decode() waits for them.
  await img.decode().catch(() => undefined)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d context')
  ctx.drawImage(img, 0, 0, width, height)
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'))
  if (!blob) throw new Error('png encode failed')
  return new Uint8Array(await blob.arrayBuffer())
}

export function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

export type RenderedCrop = Crop & { bytes: number }

/** Render one crop. `scaleCap` lets the caller retry at lower resolution to meet the byte budget. */
export async function renderCrop(board: Board, ids: Id[], world: Rect, opts: { scaleCap?: number; outline?: Rect[]; measurer?: Measurer; annotate?: boolean } = {}): Promise<RenderedCrop> {
  const size = cropSize(world, opts.scaleCap ?? 2)
  const css = await getEmbeddedCss()
  if (document.fonts?.ready) await document.fonts.ready
  const svg = buildCropSvg(board, ids, world, size, css, opts.measurer ?? domMeasurer, opts.outline, opts.annotate ?? true)
  const png = await svgToPng(svg, size.width, size.height)
  return { worldBounds: world, width: size.width, height: size.height, pngBase64: toBase64(png), bytes: png.length }
}
