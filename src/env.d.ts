/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}

/** Vite 的 ?raw 导入: 把文件原样作为字符串引入。 */
declare module '*?raw' {
  const content: string
  export default content
}
