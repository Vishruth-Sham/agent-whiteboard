import '@fontsource-variable/source-sans-3/wght.css'
// Board text is written in a marker hand, so the whiteboard reads as drawn rather than typed.
import '@fontsource/kalam/400.css'
import '@fontsource/kalam/700.css'
import 'katex/dist/katex.min.css'
import './ui/app.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { ITEM_CSS } from './render/styles.ts'

const style = document.createElement('style')
style.textContent = ITEM_CSS
document.head.appendChild(style)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
