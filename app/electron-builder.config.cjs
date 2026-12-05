// Used by `npm run dist`: the settings in electron-builder.yml plus the update feed. The feed URL comes from
// BEDROCK_UPDATE_URL at build time; the app uses the address set in its settings, so any value works when unset.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { parse } = require('yaml')

module.exports = {
  ...parse(readFileSync(join(__dirname, 'electron-builder.yml'), 'utf8')),
  publish: { provider: 'generic', url: process.env.BEDROCK_UPDATE_URL || 'https://updates.invalid/bedrock/' },
}
