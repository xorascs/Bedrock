// Browser Web App entry: initializes the IndexedDB/Cache API window.bedrock bridge first, then mounts the shared renderer.
import { createWebBridge } from './bridge.ts'

void (async () => {
  window.bedrock = await createWebBridge()
  await import('../../app/src/renderer/src/main.tsx')
})()
