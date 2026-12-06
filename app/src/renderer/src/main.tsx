import { createRoot } from 'react-dom/client'
import { App } from './App'
import '@fontsource-variable/onest'
import '@fontsource-variable/jetbrains-mono'
import 'katex/dist/katex.min.css'
import './styles.css'
import './controls.css'
import './media-player.css'
import './obsidian-bridge.css'
import './mobile.css'

createRoot(document.getElementById('root')!).render(<App />)
