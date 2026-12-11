import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Fonts are bundled from npm (self-hosted), never loaded from Google Fonts.
import '@fontsource-variable/inter/wght.css'
import '@fontsource/comfortaa/latin-700.css'
import './i18n'
import './index.css'
import App from './App.tsx'
import { listenForInstall } from './lib/installPrompt'

listenForInstall()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
