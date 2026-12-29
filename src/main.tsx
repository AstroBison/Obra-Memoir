import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

if (import.meta.env.PROD) void navigator.serviceWorker?.register('./sw.js').catch(() => {})

// Shaky hands can tap twice. A second tap must not press whatever button appears next.
let lastPress = -Infinity
document.addEventListener(
  'click',
  (event) => {
    if (!(event.target as Element).closest('button')) return
    if (event.timeStamp - lastPress < 700) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    lastPress = event.timeStamp
  },
  true,
)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
