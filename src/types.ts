export interface DiagramRef {
  key: string
  label: string
  src: string
  width: number
  height: number
}

export interface ManualItem {
  id: string
  label: string
}

export interface Manual {
  id: string
  title: string
  summary: string
  items: ManualItem[]
  diagrams: DiagramRef[]
}

export interface Manifest {
  version: string
  builtAt: string
  manuals: Manual[]
}
