// Lets node's tests load renderer modules the way Vite does: `import './links'` finds links.ts.
import { register } from 'node:module'

register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context)
  } catch (e) {
    if (!/^\\.\\.?\\//.test(specifier) || /\\.[a-z]+$/i.test(specifier)) throw e
    return next(specifier + '.ts', context)
  }
}`),
)
