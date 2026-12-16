import '@fontsource-variable/source-sans-3/wght.css'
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
