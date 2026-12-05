/**
 * The sync server a new vault connects to. Set VITE_DEFAULT_SERVER in app/.env.local when building (see README).
 * Empty when unset: the first-run screens then ask for the address. Your own one is set in Settings → Server.
 */
export const DEFAULT_SERVER: string = import.meta.env.DEV ? 'http://localhost:8787' : (import.meta.env.VITE_DEFAULT_SERVER ?? '')
