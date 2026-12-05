/** Public embed state machine, shared by the component and the demo pages. */
export type EmbedPhase = 'loading' | 'ready' | 'stalled' | 'error'

export interface AdoptionSource {
  label: string
  instanceId: string
  src: string
}

export interface AdoptPayload {
  height: number
  source: AdoptionSource
}

export interface IgnorePayload {
  height: number
  instanceId: string
  reason: 'retired' | 'foreign'
}

export interface StatusPayload {
  phase: EmbedPhase
  detail?: string
}
