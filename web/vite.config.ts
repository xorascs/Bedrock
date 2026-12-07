import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Builds the shared Bedrock renderer for browsers (Cloudflare Pages / Workers Static Assets).
// Deploy on a dedicated origin separate from /site/<vault>/ and configure server WEB_APP_ORIGIN accordingly.
// Set BEDROCK_PUBLIC=1 to ignore app/.env.local for a clean open-source build without baked-in server/OAuth defaults.
export default defineConfig({
  plugins: [react()],
  envDir: process.env.BEDROCK_PUBLIC === '1' ? false : '../app',
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0 },
  server: { fs: { allow: ['..'] } },
})
