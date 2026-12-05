// The parts of LinkHost (livePreview.ts) that come straight from the vault: spread into the host App.tsx builds.
import type { LinkHost } from './livePreview'
import { noteAliases } from './properties'
import type { Vault } from './vault'

export function vaultLinkHost(vault: Vault): Pick<LinkHost, 'notes' | 'editLine' | 'fileLink'> {
  return {
    notes: () => {
      const names = vault.linkNames() // same order as allFiles(): the name each file is linked with
      return vault.allFiles().flatMap((f, i) => {
        if (!f.path.endsWith('.md')) return []
        const text = vault.text(f.id)
        return [{ id: f.id, name: names[i], text, aliases: noteAliases(text) }]
      })
    },
    editLine: (id, line, edit) => vault.editLine(id, line, edit),
    fileLink: (id) => {
      const i = vault.allFiles().findIndex((f) => f.id === id)
      return i < 0 ? null : vault.linkNames()[i]
    },
  }
}
