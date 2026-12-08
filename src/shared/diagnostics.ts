export interface DiagnosticReport {
  schemaVersion: 1
  appVersion: string
  platform: string
  storageAvailable: boolean
  droppedEvents: number
  events: DiagnosticEvent[]
}

export interface DiagnosticEvent {
  at: string
  session: string
  sequence: number
  operation: string
  phase: string
  outcome: string
  stage?: string
  format?: string
  pending?: string
  durationMs?: number
  count?: number
  succeeded?: number
  failed?: number
  skipped?: number
  retryable?: number
  code?: string
}
