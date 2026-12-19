import '@fontsource-variable/source-sans-3/wght.css'
// Board text is written in Excalifont, a marker hand, so the whiteboard reads as drawn rather than typed.
import { loadExcalifont } from './assets/fonts/excalifont/ranges.ts'
import { getTheme } from './render/theme.ts'
import 'katex/dist/katex.min.css'
import './ui/app.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { ITEM_CSS } from './render/styles.ts'

loadExcalifont()
// Dark board by default; the document menu switches to light.
document.documentElement.dataset.theme = getTheme()

const style = document.createElement('style')
style.textContent = ITEM_CSS
document.head.appendChild(style)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
