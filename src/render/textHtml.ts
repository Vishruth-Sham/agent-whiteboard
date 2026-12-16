/**
 * Text source -> safe HTML. Supports plain text, **bold**, `inline code`, and
 * isolated TeX ($…$ or $$…$$). Raw HTML is always escaped. Math is rendered by
 * KaTeX with trust disabled and bounded macro expansion; a parse failure falls
 * back to the visible source.
 */
import katex from 'katex'

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const cache = new Map<string, string>()

export function renderMath(tex: string, display: boolean): string {
  const key = (display ? 'D' : 'I') + tex
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  let html: string
  try {
    html = katex.renderToString(tex, {
      displayMode: display,
      throwOnError: true,
      trust: false,
      strict: 'ignore',
      maxExpand: 200,
      maxSize: 8,
      output: 'html',
    })
  } catch {
    html = `<code class="wb-mathfail" title="Couldn't render this formula">${escapeHtml(tex)}</code>`
  }
  if (cache.size > 2000) cache.clear()
  cache.set(key, html)
  return html
}

function inline(s: string): string {
  // Order matters: code spans first so their contents stay literal.
  const parts = s.split(/(`[^`\n]+`)/g)
  return parts
    .map((part) => {
      if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) return `<code>${escapeHtml(part.slice(1, -1))}</code>`
      return part
        .split(/(\$\$[^$]+\$\$|\$(?=\S)[^$\n]*?\S\$(?![\dA-Za-z]))/g)
        .map((seg) => {
          if (seg.startsWith('$$') && seg.endsWith('$$') && seg.length > 4) return renderMath(seg.slice(2, -2).trim(), true)
          if (seg.startsWith('$') && seg.endsWith('$') && seg.length > 2) return renderMath(seg.slice(1, -1), false)
          return escapeHtml(seg).replace(/\*\*(?=\S)([^*\n]+?)\*\*/g, '<strong>$1</strong>')
        })
        .join('')
    })
    .join('')
}

export function textToHtml(source: string, format: 'plain' | 'rich' | 'math'): string {
  if (format === 'math') return renderMath(source, true)
  if (format === 'plain') return escapeHtml(source)
  return inline(source)
}
