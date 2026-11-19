export interface VideoInspectionProgress {
  requestId: string
  completed: number
  total: number
  path: string
  failed: boolean
}
