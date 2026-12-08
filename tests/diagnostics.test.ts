import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { configureDiagnostics, readDiagnostics, recordDiagnostic } from '../src/main/diagnostics.js'
import { registerImportsIpc } from '../src/main/ipc-imports.js'
import { ContentImportService } from '../src/main/services/content-import-service.js'

it('traces 8 successful writes, 2 failed writes, 2 retries and a pending rollback without leaking inputs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moliu-diagnostics-'))
  const db = new AppDatabase(join(dir, 'moliu.db'))
  const folder = join(dir, 'diagnostics')
  configureDiagnostics(folder)
  try {
    const service = new ContentImportService(db)
    const handlers = new Map<string, (event: unknown, raw: any) => any>()
    registerImportsIpc((channel, handler) => { handlers.set(channel, handler as (event: unknown, raw: any) => any) }, service)
    const call = (channel: string, input: unknown) => handlers.get(channel)!(undefined, input)
    const secret = 'sk-DIAGNOSTICS-SECRET'
    const path = 'C:\\私有目录\\敏感稿件.docx'
    const preview = await call('imports:preview', { kind: 'article', format: 'json', fileName: path, content: JSON.stringify(
      Array.from({ length: 10 }, (_, i) => ({ title: `私有标题 ${i}`, body: `私有正文 ${secret} ${i}` }))
    ) })
    const original = db.recordArtifactImport.bind(db)
    const failure = vi.spyOn(db, 'recordArtifactImport').mockImplementation(input => {
      if (['私有标题 2', '私有标题 7'].includes(input.source?.title as string)) throw new Error(`私有错误 ${secret} ${path}`)
      original(input)
    })
    await call('imports:commit', { token: preview.token })
    failure.mockRestore()
    await call('imports:commit', { token: preview.token })
    expect(db.listArticles()).toHaveLength(10)

    const draft = { id: randomUUID(), body: `# 私有正文 ${secret}`, material: '{"problems":[{"issue":"私有批注"}]}', layout: '', articleId: '', articleVersionId: '', layoutId: '' }
    call('imports:pending:save', { stage: 'review', draft })
    call('imports:pending:list', 'review')
    const review = await call('imports:preview', { kind: 'review', content: draft.material })
    const failPending = vi.spyOn(db, 'recordArtifactImport').mockImplementationOnce(() => { throw new Error(secret) })
    expect(() => call('imports:pending:complete', { stage: 'review', draft, body: draft.body, materialToken: review.token })).toThrow(secret)
    failPending.mockRestore()
    expect(db.listArticles()).toHaveLength(10)

    const report = await readDiagnostics('test')
    const partial = report.events.find(event => event.phase === 'commit' && event.outcome === 'partial')!
    const filtered = await readDiagnostics('test', partial.operation)
    expect(filtered.events.map(event => [event.phase, event.outcome])).toEqual([
      ['preview', 'started'], ['preview', 'completed'], ['commit', 'started'], ['commit', 'partial'], ['commit', 'started'], ['commit', 'completed']
    ])
    expect(partial).toMatchObject({ succeeded: 8, failed: 2, retryable: 2 })
    expect(filtered.events.at(-1)).toMatchObject({ succeeded: 2, failed: 0 })
    const pending = report.events.filter(event => event.pending)
    expect(new Set(pending.map(event => event.pending)).size).toBe(1)
    expect(pending.at(-1)).toMatchObject({ phase: 'pending-complete', outcome: 'rolled-back' })
    const disk = await readFile(join(folder, 'diagnostics-0.jsonl'), 'utf8')
    for (const text of [disk, JSON.stringify(report)]) {
      for (const marker of [secret, '私有正文', '私有批注', '私有目录', '私有标题', preview.token, draft.id]) expect(text).not.toContain(marker)
    }
  } finally {
    db.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('rotates a full segment and tolerates an interrupted line', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moliu-diagnostics-rotation-'))
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'diagnostics-0.jsonl'), Buffer.alloc(5 * 1024 * 1024, 'x'))
    configureDiagnostics(dir)
    const operation = randomUUID()
    recordDiagnostic({ operation, phase: 'renderer', outcome: 'interrupted', code: 'RENDERER_GONE' })
    const first = await readDiagnostics('test', operation)
    expect(first.events).toHaveLength(1)
    expect((await readFile(join(dir, 'diagnostics-1.jsonl'))).length).toBe(5 * 1024 * 1024)
    await writeFile(join(dir, 'diagnostics-2.jsonl'), '{"incomplete":')
    expect((await readDiagnostics('test', operation)).events).toEqual(first.events)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
