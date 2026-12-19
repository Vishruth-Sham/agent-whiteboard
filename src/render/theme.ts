/**
 * Board theme. Dark is the default. Items store their colours as light-board hex values, so the
 * dark board maps them when it draws: the fixed palette to hand-picked dark-board shades, any
 * other colour by flipping its lightness. Model crops are always drawn light, as before.
 */
export type Theme = 'dark' | 'light'

const KEY = 'wb.theme'
function load(): Theme {
  try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark' } catch { return 'dark' }
}
let current: Theme = typeof window === 'undefined' ? 'light' : load()

export const getTheme = (): Theme => current
/** Saves the choice and reloads, so every cached render is redrawn in the new colours. */
export function setTheme(t: Theme): void {
  try { localStorage.setItem(KEY, t) } catch { /* private mode */ }
  location.reload()
}
/** Run `fn` with a theme in force (crops for the model are always light). */
export function withTheme<T>(t: Theme, fn: () => T): T {
  const was = current
  current = t
  try { return fn() } finally { current = was }
}

export const SURFACE_LIGHT = '#FAFAF7'
export const SURFACE_DARK = '#17181A'
export const surface = (): string => (current === 'dark' ? SURFACE_DARK : SURFACE_LIGHT)

/** Strokes and text: light-board ink to dark-board ink. */
const INK_DARK: Record<string, string> = {
  '#23282d': '#E6E4DE', // the person's pen, black
  '#234d86': '#8EB6F4', // the collaborator's blue
  '#c0392b': '#F08A7E',
  '#2e7d4f': '#72D39C',
  '#c26a12': '#F2A65A',
  '#6a3fb5': '#BB9CF6',
  '#6b7078': '#A4A9B1',
  '#6b7280': '#8E949D', // table rules
  '#4a3312': '#F0D49A',
  '#b5532f': '#F09A76',
}
/** Fills: pale light-board tints to deep dark-board tints. */
const FILL_DARK: Record<string, string> = {
  '#e3ecf8': '#1D2B42',
  '#fbe4e1': '#3B2220',
  '#e1f3e8': '#1A3325',
  '#fdebd5': '#3A2A16',
  '#eee6fa': '#2B2340',
  '#eeeeec': '#2C2E31',
  '#dadad6': '#383A3E',
  '#fff2d6': '#372D17',
}

function hexToHsl(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1]!, 16)
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h / 6, s, l]
}
function hslToHex(h: number, s: number, l: number): string {
  const f = (n: number) => {
    const k = (n + h * 12) % 12
    const a = s * Math.min(l, 1 - l)
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(c * 255).toString(16).padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}

export function ink(c: string): string {
  if (current === 'light') return c
  const k = c.toLowerCase()
  if (INK_DARK[k]) return INK_DARK[k]!
  const hsl = hexToHsl(k)
  if (!hsl) return c
  const [h, s, l] = hsl
  return l < 0.6 ? hslToHex(h, Math.min(s, 0.75), 1 - l * 0.55) : c
}

export function tint(c: string): string {
  if (current === 'light') return c
  const k = c.toLowerCase()
  if (FILL_DARK[k]) return FILL_DARK[k]!
  const hsl = hexToHsl(k)
  if (!hsl) return c
  const [h, s, l] = hsl
  return l > 0.5 ? hslToHex(h, Math.min(s, 0.4), 0.11 + (1 - l) * 0.5) : c
}
