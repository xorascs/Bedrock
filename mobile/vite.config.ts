import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Builds the desktop renderer for Android's WebView: same code, entered through src/main.ts (the mobile bridge first).
export default defineConfig({
  plugins: [react()],
  envDir: '../app', // VITE_DEFAULT_SERVER and the like, shared with the desktop build
  // assets as files, not data: URLs: the page's CSP (default-src 'self') refuses data: fonts.
  // target chrome69: lets Android 8-9 devices run even before Play Store updates System WebView.
  build: { outDir: 'dist', emptyOutDir: true, target: 'chrome69', assetsInlineLimit: 0 },
  server: { fs: { allow: ['..'] } },
})
