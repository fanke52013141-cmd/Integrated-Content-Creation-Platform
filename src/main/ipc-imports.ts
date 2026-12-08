import { z } from 'zod'
import type { IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { pendingImportDraftSchema, type ContentImportService } from './services/content-import-service.js'
import { diagnosticCorrelation, recordDiagnostic } from './diagnostics.js'

type RegisterHandler = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) => void

const kind = z.enum(['account', 'hot-item', 'topic', 'framework', 'article', 'review', 'visual-plan', 'layout', 'publish-form', 'prompt'])
const format = z.enum(['json', 'markdown', 'csv', 'docx', 'html', 'text'])
const id = z.string().uuid()
const pendingStage = z.enum(['review', 'visual-plan', 'layout', 'publish-form'])
const associations = z.object({
  visualStudio: z.boolean().optional(),
  accountId: id.optional(),
  accountIds: z.array(id).max(500).optional(),
  topicId: id.optional(),
  frameworkId: id.optional(),
  articleId: id.optional(),
  articleVersionId: id.optional(),
  layoutId: id.optional()
}).optional()

export function registerImportsIpc(handle: RegisterHandler, service: ContentImportService): void {
  const operations = new Map<string, { operation: string; stage: z.infer<typeof kind> }>()
  handle('imports:pending:get', (_event, raw: unknown) => service.getPending(pendingStage.parse(raw)))
  handle('imports:pending:list', (_event, raw: unknown) => {
    const stage = pendingStage.parse(raw)
    const entries = service.listPending(stage)
    for (const entry of entries) recordDiagnostic({ operation: randomUUID(), stage, pending: diagnosticCorrelation(stage, entry.id), phase: 'pending-restore', outcome: 'completed' })
    return entries
  })
  handle('imports:pending:save', (_event, raw: unknown) => {
    const { stage, draft } = z.object({ stage: pendingStage, draft: pendingImportDraftSchema.nullable() }).parse(raw)
    const context = { operation: randomUUID(), stage, pending: diagnosticCorrelation(stage, draft?.id), phase: 'pending-save' } as const
    try {
      service.savePending(stage, draft)
      if (draft) recordDiagnostic({ ...context, outcome: 'completed' })
    } catch (error) {
      recordDiagnostic({ ...context, outcome: 'failed', code: 'PENDING_WRITE_FAILED' })
      throw error
    }
  })
  handle('imports:pending:complete', (_event, raw: unknown) => {
    const input = z.object({
    stage: pendingStage, draft: pendingImportDraftSchema, body: z.string().max(1_000_000),
    layoutToken: id.optional(), materialToken: id.optional(),
    replacePublishFields: z.record(z.string(), z.string()).optional()
    }).parse(raw)
    const context = { operation: randomUUID(), stage: input.stage, pending: diagnosticCorrelation(input.stage, input.draft.id), phase: 'pending-complete' } as const
    const started = Date.now()
    let rolledBack = false
    recordDiagnostic({ ...context, outcome: 'started' })
    try {
      const result = service.completePending(input, () => { rolledBack = true })
      recordDiagnostic({ ...context, outcome: 'completed', succeeded: 1, durationMs: Date.now() - started })
      return result
    } catch (error) {
      recordDiagnostic({ ...context, outcome: rolledBack ? 'rolled-back' : 'failed', code: 'PENDING_REJECTED', durationMs: Date.now() - started })
      throw error
    }
  })
  handle('imports:pick', (_event, raw: unknown) => service.pickFile(z.object({ kind }).parse(raw).kind))
  handle('imports:preview', async (_event, raw: unknown) => {
    const input = z.object({
      kind,
      filePath: z.string().trim().min(1).max(4096).optional(),
      content: z.string().max(1_000_000).optional(),
      fileName: z.string().trim().max(255).optional(),
      format: format.optional()
    }).refine((value) => Boolean(value.filePath || value.content !== undefined), {
      message: '需要选择文件或粘贴内容'
    }).parse(raw)
    const context = { operation: randomUUID(), stage: input.kind, phase: 'preview' } as const
    const started = Date.now()
    recordDiagnostic({ ...context, format: input.format, outcome: 'started' })
    try {
      const result = await service.preview(input)
      operations.set(result.token, context)
      if (operations.size > 512) {
        const oldest = operations.keys().next().value
        if (oldest) operations.delete(oldest)
      }
      recordDiagnostic({ ...context, format: result.source.format, outcome: result.errors.length ? 'failed' : 'completed', count: result.items.length,
        skipped: input.kind === 'article' ? result.warnings.filter(warning => warning.endsWith('已跳过')).length : undefined,
        code: result.errors.length ? 'INVALID_INPUT' : undefined, durationMs: Date.now() - started })
      return result
    } catch (error) {
      recordDiagnostic({ ...context, outcome: 'failed', code: 'PREVIEW_FAILED', durationMs: Date.now() - started })
      throw error
    }
  })
  handle('imports:commit', async (_event, raw: unknown) => {
    const input = z.object({
    token: z.string().trim().min(10).max(100),
    associations,
    mode: z.enum(['create', 'new-version']).optional(),
    mapping: z.record(z.string(), z.string().max(100)).optional(),
    replacePublishFields: z.record(z.string(), z.string()).optional(),
    correctedArticleBodies: z.record(z.string(), z.string().max(1_000_000)).optional()
    }).parse(raw)
    const context = { ...(operations.get(input.token) ?? { operation: randomUUID() }), phase: 'commit' } as const
    const started = Date.now()
    recordDiagnostic({ ...context, outcome: 'started' })
    try {
      const result = await service.commit(input)
      if (!result.retryIndexes?.length) operations.delete(input.token)
      recordDiagnostic({ ...context, outcome: result.failed.length ? result.created.length ? 'partial' : 'failed' : 'completed',
        succeeded: result.created.length, failed: result.failed.length, retryable: result.retryIndexes?.length ?? 0,
        code: result.failed.length ? 'IMPORT_PARTIAL' : undefined, durationMs: Date.now() - started })
      return result
    } catch (error) {
      recordDiagnostic({ ...context, outcome: 'failed', code: 'IMPORT_REJECTED', durationMs: Date.now() - started })
      throw error
    }
  })
  handle('imports:download-template', (_event, raw: unknown) => service.downloadTemplate(z.object({ kind }).parse(raw).kind))
  handle('imports:export', (_event, raw: unknown) => service.export(z.object({
    kind,
    format: z.enum(['json', 'markdown']),
    ids: z.array(z.string().trim().min(1).max(100)).max(500).optional()
  }).parse(raw)))
}
