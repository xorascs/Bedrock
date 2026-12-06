// The parts of LinkHost (livePreview.ts) that come straight from the vault: spread into the host App.tsx builds.
import type { LinkHost } from './livePreview'
import { noteAliases } from './properties'
import type { Vault } from './vault'

export function vaultLinkHost(vault: Vault, activePath: () => string | undefined): Pick<LinkHost, 'notes' | 'editLine' | 'fileLink' | 'formatLink'> {
  return {
    notes: () => {
      const visible = vault.allFiles().filter((f) => !vault.isExcluded(f.path))
      const names = vault.linkNames()
      return visible.flatMap((f, i) => {
        if (!f.path.endsWith('.md')) return []
        const text = vault.text(f.id)
        return [{ id: f.id, name: names[i], text, aliases: noteAliases(text) }]
      })
    },
    editLine: (id, line, edit) => vault.editLine(id, line, edit),
    fileLink: (id) => {
      const path = vault.entry(id)?.path
      return path ? vault.linkTo(path, activePath() ?? '') : null
    },
    formatLink: (target, alias, sub) => {
      const id = vault.resolve(target, false, activePath())
      const path = id ? vault.entry(id)?.path : undefined
      if (!path) return `[[${target}${sub ?? ''}${alias ? `|${alias}` : ''}]]`
      return vault.linkTo(path, activePath() ?? '', alias ?? '', sub ?? '')
    },
  }
}
