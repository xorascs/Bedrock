import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Builds the desktop renderer for Android's WebView: same code, entered through src/main.ts (the mobile bridge first).
// Set BEDROCK_PUBLIC=1 to ignore app/.env.local and build a clean open-source APK without any server URL or OAuth client ID.
export default defineConfig({
  plugins: [react()],
  envDir: process.env.BEDROCK_PUBLIC === '1' ? false : '../app', // VITE_DEFAULT_SERVER and the like, shared with the desktop build
  // assets as files, not data: URLs: the page's CSP (default-src 'self') refuses data: fonts.
  // target chrome69: lets Android 8-9 devices run even before Play Store updates System WebView.
  build: { outDir: 'dist', emptyOutDir: true, target: 'chrome69', assetsInlineLimit: 0 },
  server: { fs: { allow: ['..'] } },
})
