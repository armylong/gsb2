import type { InjectionKey, Ref } from 'vue'
import type { LayerConfigs } from '../types'
import type { EventRecorder } from './recorder'

export interface PaneContext {
  paneId: string
  recorder: EventRecorder
  configs: Ref<LayerConfigs>
  locked: Ref<boolean>
  resetToken: Ref<number>
}

export const PaneContextKey: InjectionKey<PaneContext> = Symbol('PaneContext')
