import '@fontsource-variable/commissioner/index.css'
import { createRoot } from 'react-dom/client'
import type { Api } from '../preload'
import { App } from './App'
import './styles.css'
import { startTheme } from './theme'

declare global { interface Window { medpdf: Api } }
startTheme()
createRoot(document.getElementById('root')!).render(<App />)
