// Allows importing extensionless TypeScript modules from ../app/src/renderer/src/* in Node.
import { existsSync } from 'node:fs'
import * as moduleApi from 'node:module'
import { fileURLToPath } from 'node:url'

const tryResolveTs = (specifier, parentURL) => {
  if (!parentURL || !/^\.\.?\//.test(specifier) || /\.[a-z0-9]+$/i.test(specifier)) return null
  const candidate = new URL(`${specifier}.ts`, parentURL)
  return existsSync(fileURLToPath(candidate)) ? candidate.href : null
}

if (typeof moduleApi.registerHooks === 'function') {
  moduleApi.registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (err) {
        const tsUrl = tryResolveTs(specifier, context.parentURL)
        if (tsUrl) return nextResolve(tsUrl, context)
        throw err
      }
    },
  })
} else {
  moduleApi.register(
    'data:text/javascript,' +
      encodeURIComponent(`
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context)
  } catch (e) {
    if (!context.parentURL || !/^\\.\\.?\\//.test(specifier) || /\\.[a-z0-9]+$/i.test(specifier)) throw e
    const candidate = new URL(specifier + '.ts', context.parentURL)
    if (existsSync(fileURLToPath(candidate))) return next(candidate.href, context)
    throw e
  }
}`),
  )
}
