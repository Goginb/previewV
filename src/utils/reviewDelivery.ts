export interface ReviewDestination {
  id: string
  name: string
  source?: string
  needsTarget?: boolean
  path?: string
  task?: number
  error?: string
  counts?: Record<string, number>
  destinations?: {id:number;name:string}[]
  options?: { id: number; name: string }[]
}
export interface DeliveryPlan { token: string; targets: ReviewDestination[] }
export interface DeliveryChoice { id: string; status: number | null; repeat: boolean }
export interface DeliveryResult { id: string; name: string; sent?: number; skipped?: number; status?: number|null; error?: string }
