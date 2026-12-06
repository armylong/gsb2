// 让 Node 的 --experimental-transform-types 能解析 TS 源码里的 `./x.js` 说明符
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
      try {
        return nextResolve(specifier.replace(/\.js$/, '.ts'), context)
      } catch {
        return nextResolve(specifier, context)
      }
    }
    return nextResolve(specifier, context)
  },
})
