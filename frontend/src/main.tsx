
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { applyTheme, storedChoice, watchSystemTheme } from './lib/theme'
import './styles/tokens.css'
import './styles/base.css'
import './styles/pages.css'
import './styles/responsive.css'
import './styles/performance.css'
import './styles/reports.css'
import './styles/hurray.css'

// theme-init.js has normally done this already; this covers a blocked or missing script.
applyTheme(storedChoice())
watchSystemTheme()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
