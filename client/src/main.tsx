import './polyfills'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary'

// Installability + offline shell ("save to home screen"). Dev builds skip it
// so Vite's HMR never fights a stale cache.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* non-fatal */ })
  })
}

// A tab left open across a deploy still asks for the old build's lazy chunks
// (by hash), which no longer exist — Safari reports that as "Importing a module
// script failed". Reload once to pick up the current build. The timestamp guard
// stops a reload loop if the chunk is genuinely broken rather than stale.
window.addEventListener('vite:preloadError', (event) => {
  const KEY = 'presio:chunk-reload'
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0)
    if (Date.now() - last < 30_000) return
    sessionStorage.setItem(KEY, String(Date.now()))
  } catch {
    return
  }
  event.preventDefault()
  window.location.reload()
})

// Installed app (added to the home screen) only: opt into the full-bleed
// viewport so safe-area insets become available and the UI can span the
// screen edge to edge. Browser tabs keep the plain meta, so nothing shifts
// under the notch there. `navigator.standalone` covers older iOS Safari.
const nav = navigator as Navigator & { standalone?: boolean }
if (window.matchMedia('(display-mode: standalone)').matches || nav.standalone) {
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute('content', 'width=device-width, initial-scale=1.0, viewport-fit=cover')
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
