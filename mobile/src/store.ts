// The Android app's own settings: vaults, active vault, personal prefs, Google account (Preferences, i.e. app-private
// SharedPreferences) and secrets (access keys, in the Android Keystore through capacitor-secure-storage-plugin).
import { Preferences } from '@capacitor/preferences'
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin'
import { migrate, type Stored, type StoredVault } from '../../app/src/main/config.ts'

const KEY = 'bedrock.stored'
export let stored: Stored = migrate(null)

export async function loadStored() {
  const { value } = await Preferences.get({ key: KEY })
  try {
    stored = migrate(value ? JSON.parse(value) : null)
  } catch {
    stored = migrate(null)
  }
}

/** Saves everything but secrets (vaults' accessKey stays out: it lives in the Keystore). */
export const saveStored = () =>
  Preferences.set({ key: KEY, value: JSON.stringify({ ...stored, vaults: stored.vaults.map(({ accessKey: _k, ...v }) => v) }) })

export const activeVault = (): StoredVault | undefined => stored.vaults.find((v) => v.id === stored.active)

const secretKey = (vaultId: string) => `key.${vaultId}`
/** The vault's access key, or null. */
export async function readKey(vault: StoredVault): Promise<string | null> {
  try {
    return (await SecureStoragePlugin.get({ key: secretKey(vault.id) })).value || null
  } catch {
    return null // no such key
  }
}
export async function writeKey(vault: StoredVault, key: string | null) {
  if (key) await SecureStoragePlugin.set({ key: secretKey(vault.id), value: key })
  else await SecureStoragePlugin.remove({ key: secretKey(vault.id) }).catch(() => {})
}
