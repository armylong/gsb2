import type { InjectionKey } from 'vue'
import type { Store } from './composables/useStore'

export const STORE_KEY: InjectionKey<Store> = Symbol('knitting-store')
