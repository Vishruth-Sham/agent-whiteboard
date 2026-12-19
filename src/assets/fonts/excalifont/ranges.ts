/**
 * Excalifont, the hand-drawn font of Excalidraw, licensed under the SIL Open Font License 1.1
 * (https://github.com/excalidraw/excalidraw, packages/excalidraw/fonts/Excalifont). Copied from
 * @excalidraw/excalidraw 0.18.1, split into the same subsets it ships.
 */
import latin from './excalifont-latin.woff2?url'
import latinExt from './excalifont-latin-ext.woff2?url'
import greek from './excalifont-greek.woff2?url'

export const EXCALIFONT_FACES: Array<{ url: string; range: string }> = [
  { url: latin, range: 'U+20-7e,U+a0-a3,U+a5-a6,U+a8-ab,U+ad-b1,U+b4,U+b6-b8,U+ba-ff,U+131,U+152-153,U+2bc,U+2c6,U+2da,U+2dc,U+304,U+308,U+2013-2014,U+2018-201a,U+201c-201e,U+2020,U+2022,U+2024-2026,U+2030,U+2039-203a,U+20ac,U+2122,U+2212' },
  { url: latinExt, range: 'U+100-130,U+132-137,U+139-149,U+14c-151,U+154-17e,U+192,U+1fc-1ff,U+218-21b,U+237,U+1e80-1e85,U+1ef2-1ef3,U+2113' },
  { url: greek, range: 'U+37e,U+384-38a,U+38c,U+38e-393,U+395-3a1,U+3a3-3a8,U+3aa-3cf,U+3d7' },
]

/** Registers the faces with the page. The measurer re-measures when they finish loading. */
export function loadExcalifont(): void {
  if (typeof document === 'undefined') return
  const css = EXCALIFONT_FACES.map((f) => `@font-face{font-family:'Excalifont';font-style:normal;font-weight:400;font-display:swap;src:url(${f.url}) format('woff2');unicode-range:${f.range}}`).join('\n')
  const el = document.createElement('style')
  el.dataset.font = 'excalifont'
  el.textContent = css
  document.head.append(el)
}
