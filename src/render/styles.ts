/**
 * CSS shared verbatim by the live board, the measuring element and the
 * model-crop renderer, so wrapping and metrics are identical in all three.
 */
/** Board text: Excalifont, a marker hand. Source Sans covers what it lacks (symbols, Cyrillic). */
export const FONT_STACK = `'Excalifont', 'Source Sans 3 Variable', 'Source Sans 3', system-ui, -apple-system, 'Segoe UI', sans-serif`
export const MONO_STACK = `ui-monospace, 'SF Mono', Menlo, Consolas, monospace`
export const LABEL_FONT_SIZE = 14
export const SURFACE = '#FAFAF7'
export const ASSUME_FILL = '#FFF2D6'
export const ASSUME_INK = '#4A3312'
export const CHECK_INK = '#B5532F'

export const ITEM_CSS = `
.wb-text{position:absolute;box-sizing:border-box;width:max-content;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;
  font-family:${FONT_STACK};line-height:1.36;font-weight:400;font-kerning:normal;text-align:left;letter-spacing:0}
.wb-text.center{text-align:center}
.wb-text.math{white-space:nowrap}
.wb-text strong{font-weight:650}
.wb-text code{font-family:${MONO_STACK};font-size:.88em;background:rgba(35,40,45,.07);border-radius:3px;padding:0 .25em}
.wb-text code.wb-mathfail{background:rgba(181,83,47,.12);white-space:pre-wrap}
.wb-text .katex{font-size:1.12em}
.wb-text .katex-display{margin:0;text-align:left}
.wb-text.rich .katex-display{margin:.25em 0}
.wb-text .katex-display>.katex{text-align:left}
.wb-text.filled{padding:8px 12px;border-radius:5px}
.wb-text[data-role="assumption"]::before{content:"Assume";display:block;font-size:11px;line-height:1.3;font-weight:650;
  letter-spacing:.06em;text-transform:uppercase;opacity:.75;margin-bottom:2px}
.wb-text[data-role="correction"]{border-left:3px solid ${CHECK_INK};padding-left:10px}
.wb-text[data-role="correction"]::before{content:"Check";display:block;font-size:11px;line-height:1.3;font-weight:650;
  letter-spacing:.06em;text-transform:uppercase;color:${CHECK_INK};margin-bottom:2px}
.wb-label{position:absolute;box-sizing:border-box;width:max-content;white-space:nowrap;font-family:${FONT_STACK};
  font-size:${LABEL_FONT_SIZE}px;line-height:1.25;padding:1px 5px;border-radius:4px;background:var(--surface,${SURFACE})}
`
