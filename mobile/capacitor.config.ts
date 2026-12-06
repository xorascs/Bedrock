import type { CapacitorConfig } from '@capacitor/cli'

// The Android app: the desktop renderer (app/src/renderer) built by vite.config.ts into dist/, with a mobile bridge.
// BEDROCK_DEV=1 npx cap sync android: a build that may talk to a local wrangler dev server over plain http
// (the emulator reaches the computer as 10.0.2.2). Release builds stay https-only.
const dev = process.env.BEDROCK_DEV === '1'

const config: CapacitorConfig = {
  appId: 'app.bedrock',
  appName: 'Bedrock',
  webDir: 'dist',
  server: dev ? { androidScheme: 'http', cleartext: true } : undefined,
  plugins: {
    SystemBars: {
      insetsHandling: 'css',
      initialViewportFitValueHint: 'cover',
    },
    SocialLogin: {
      providers: {
        google: true,
        facebook: false,
        apple: false,
        twitter: false,
      },
    },
  },
}

export default config
