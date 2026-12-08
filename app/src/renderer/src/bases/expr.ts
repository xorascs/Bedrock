// The Bases formula language lives in shared/ (the public site evaluates it too); here it gets the app's language.
import { setExprLocale } from '../../../../../shared/expr.ts'
import { LOCALE, tx } from '../i18n.ts'

setExprLocale(tx, LOCALE)
export * from '../../../../../shared/expr.ts'
