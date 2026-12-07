import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

// Set BEDROCK_PUBLIC=1 to ignore app/.env.local and build a neutral release
// without baked-in server URLs or personal OAuth keys (each user keeps their own).
// Note: electron-vite treats `envDir: false` as falsy (`config.envDir || root`), so use a nonexistent path.
const envDir = process.env.BEDROCK_PUBLIC === '1' ? '__public_no_env__' : undefined

export default defineConfig({
  main: { envDir },
  preload: { envDir },
  renderer: { envDir, plugins: [react()] },
})
