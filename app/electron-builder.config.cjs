// Used by `npm run dist`: the settings in electron-builder.yml plus the fixed GitHub Releases update feed.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { parse } = require('yaml')

module.exports = {
  ...parse(readFileSync(join(__dirname, 'electron-builder.yml'), 'utf8')),
  publish: {
    provider: 'github',
    owner: 'xorascs',
    repo: 'Bedrock',
    releaseType: 'release',
  },
}
