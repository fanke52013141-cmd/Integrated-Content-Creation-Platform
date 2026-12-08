import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { DiagnosticEvent, DiagnosticReport } from '../shared/diagnostics.js'

const session = randomUUID()
const files = 5
const segmentBytes = 5 * 1024 * 1024
const retentionMs = 7 * 24 * 60 * 60 * 1000
const maxQueue = 256
const reportLimit = 200
const number = z.number().int().nonnegative().optional()
const eventSchema = z.object({
  operation: z.string().regex(/^[a-f0-9-]{36}$/),
  phase: z.enum(['session', 'renderer', 'preview', 'commit', 'pending-save', 'pending-restore', 'pending-complete', 'cancel', 'layout']),
  outcome: z.enum(['started', 'completed', 'failed', 'partial', 'rolled-back', 'cancelled', 'interrupted']),
  stage: z.enum(['account', 'hot-item', 'topic', 'framework', 'article', 'review', 'visual-plan', 'layout', 'publish-form', 'prompt']).optional(),
  format: z.enum(['json', 'markdown', 'csv', 'docx', 'html', 'text']).optional(),
  pending: z.string().regex(/^[a-f0-9]{24}$/).optional(),
  durationMs: number, count: number, succeeded: number, failed: number, skipped: number, retryable: number,
  code: z.enum(['INVALID_INPUT', 'PREVIEW_FAILED', 'IMPORT_REJECTED', 'IMPORT_PARTIAL', 'PENDING_WRITE_FAILED', 'PENDING_REJECTED', 'LAYOUT_FAILED', 'RENDERER_GONE', 'RENDER_LOAD_FAILED', 'PROCESS_ERROR']).optional()
})
const storedSchema = eventSchema.extend({ at: z.iso.datetime(), session: z.uuid(), sequence: z.number().int().positive() })
type EventInput = z.input<typeof eventSchema>

let folder: string | undefined
let sequence = 0
let queued = 0
let dropped = 0
let available = true
let tail = Promise.resolve()

export function configureDiagnostics(path: string): void {
  folder = path
}

export function flushDiagnostics(): Promise<void> {
  return tail
}

export function diagnosticCorrelation(stage: string, id?: string): string {
  return createHash('sha256').update(stage).update(':').update(id ?? 'legacy').digest('hex').slice(0, 24)
}

function filename(path: string, index: number): string {
  return join(path, `diagnostics-${index}.jsonl`)
}

export function recordDiagnostic(input: EventInput): void {
  const path = folder
  if (!path) return
  const result = eventSchema.safeParse(input)
  if (!result.success || queued >= maxQueue) { dropped++; return }
  const event: DiagnosticEvent = { ...result.data, at: new Date().toISOString(), sequence: ++sequence, session }
  const line = `${JSON.stringify(event)}\n`
  queued++
  tail = tail.then(async () => {
    await mkdir(path, { recursive: true })
    const current = filename(path, 0)
    const info = await stat(current).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    })
    if (info && info.size + Buffer.byteLength(line) > segmentBytes) {
      await rm(filename(path, files - 1), { force: true })
      for (let i = files - 2; i >= 0; i--) {
        await rename(filename(path, i), filename(path, i + 1)).catch(error => {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        })
      }
    }
    for (let i = 0; i < files; i++) {
      const file = filename(path, i)
      const age = await stat(file).catch(() => undefined)
      if (age && Date.now() - age.mtimeMs > retentionMs) await rm(file, { force: true })
    }
    await appendFile(current, line, 'utf8')
    available = true
  }).catch(() => { available = false; dropped++ }).finally(() => { queued-- })
}

export async function readDiagnostics(appVersion: string, operation?: string): Promise<DiagnosticReport> {
  await tail
  const events: DiagnosticEvent[] = []
  const path = folder
  const cutoff = Date.now() - retentionMs
  if (path) for (let i = 0; i < files && events.length < reportLimit; i++) {
    const content = await readFile(filename(path, i), 'utf8').catch(() => '')
    for (const line of content.split('\n').reverse()) {
      if (!line) continue
      try {
        const entry = storedSchema.safeParse(JSON.parse(line))
        if (entry.success && Date.parse(entry.data.at) >= cutoff && (!operation || entry.data.operation === operation)) events.push(entry.data)
      } catch { /* Interrupted writes can leave an incomplete final line. */ }
      if (events.length >= reportLimit) break
    }
  }
  return { schemaVersion: 1, appVersion, platform: process.platform, storageAvailable: available && Boolean(path), droppedEvents: dropped, events: events.reverse() }
}

export async function exportDiagnostics(appVersion: string, operation?: string): Promise<boolean> {
  const report = await readDiagnostics(appVersion, operation)
  const { dialog } = await import('electron')
  const result = await dialog.showSaveDialog({
    title: '导出本地诊断报告', defaultPath: `心流诊断-${new Date().toISOString().slice(0, 10)}.json`,
    filters: [{ name: '诊断报告', extensions: ['json'] }]
  })
  if (result.canceled || !result.filePath) return false
  await writeFile(result.filePath, JSON.stringify(report, null, 2), 'utf8')
  return true
}
