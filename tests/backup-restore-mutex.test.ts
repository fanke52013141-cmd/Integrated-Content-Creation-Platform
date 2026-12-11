import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({ dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) } }))

import { AppDatabase } from '../src/main/database.js'
import { OperationGate } from '../src/main/services/operation-gate.js'
import { TaskRunner } from '../src/main/services/task-runner.js'
import { WorkspaceService } from '../src/main/services/workspace-service.js'
import { coordinateBackupRestore } from '../src/main/services/restore-coordinator.js'
import { cancelAllGenerations } from '../src/main/services/generation-registry.js'

const tempDirs: string[] = []
const databases: AppDatabase[] = []

function makeDb(filePath = ':memory:'): AppDatabase {
  const db = new AppDatabase(filePath)
  databases.push(db)
  return db
}

afterEach(() => {
  cancelAllGenerations()
  for (const db of databases.splice(0)) {
    try { db.close() } catch { /* ignore */ }
  }
  for (const dir of tempDirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('备份恢复与后台任务互斥 (Req 14)', () => {
  it('Task_Runner 将后台任务登记到 Operation_Gate，恢复进行中拒绝新任务（Req 14.1, 14.2）', async () => {
    const db = makeDb()
    const gate = new OperationGate()
    const runner = new TaskRunner(db, () => {}, gate)

    // 1. 后台任务运行期间，OperationGate 能感知到它（独占操作会被挡住）
    let releaseTask!: () => void
    const bgTask = runner.run(
      { domain: 'articles', origin: 'background' },
      () => new Promise<string>((resolve) => { releaseTask = () => resolve('done') })
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    await expect(gate.run(() => 'x', true, 'app:backup-restore')).rejects.toThrow('文章任务')
    releaseTask()
    await expect(bgTask).resolves.toBe('done')

    // 2. 恢复独占期间，TaskRunner 拒绝新任务（无论是后台还是界面）
    let releaseRestore!: () => void
    const restoring = gate.run(
      () => new Promise<void>((resolve) => { releaseRestore = resolve }),
      true,
      'app:backup-restore'
    )
    await expect(runner.run({ domain: 'topics', origin: 'background' }, async () => 'nope'))
      .rejects.toThrow('正在备份或恢复数据，请稍后再操作')
    await expect(runner.run({ domain: 'topics', origin: 'ui' }, async () => 'nope'))
      .rejects.toThrow('正在备份或恢复数据，请稍后再操作')

    releaseRestore()
    await restoring

    // 恢复结束后可以正常发起任务
    await expect(runner.run({ domain: 'topics', origin: 'background' }, async () => 'ok')).resolves.toBe('ok')
  })

  it('存在在途任务时恢复先返回需确认；确认后取消全部任务、等待结束再独占恢复（Req 14.3）', async () => {
    const db = makeDb()
    const gate = new OperationGate()
    const runner = new TaskRunner(db, () => {}, gate)
    const events: string[] = []

    const bgTask = runner.run({ domain: 'articles', origin: 'background' }, (signal) => new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        events.push('task-aborted')
        setTimeout(() => {
          events.push('task-settled')
          reject(new Error('cancelled'))
        }, 20)
      }, { once: true })
    }))
    const bgSettled = bgTask.catch(() => 'cancelled')
    await new Promise((resolve) => setTimeout(resolve, 10))

    const restoreBackup = vi.fn(async () => {
      events.push('restore-start')
      expect(gate.isExclusive).toBe(true)
      expect(runner.hasActive()).toBe(false)
      return { restoredImages: 2 }
    })

    const deps = {
      operationGate: gate,
      hasActiveWork: () => runner.hasActive(),
      cancelAllWork: () => { cancelAllGenerations() },
      waitForIdle: () => runner.waitForIdle(),
      restoreBackup
    }

    // 未确认：返回 needsConfirmation，不取消也不恢复
    const first = await coordinateBackupRestore({ bundleDir: '/tmp/b' }, deps)
    expect(first.needsConfirmation).toBe(true)
    expect(restoreBackup).not.toHaveBeenCalled()
    expect(runner.hasActive()).toBe(true)

    // 确认后：先取消并等待任务结束，再执行独占恢复
    const second = await coordinateBackupRestore({ bundleDir: '/tmp/b', confirmed: true }, deps)
    expect(second).toEqual({ restoredImages: 2 })
    expect(await bgSettled).toBe('cancelled')
    expect(events).toEqual(['task-aborted', 'task-settled', 'restore-start'])
  })

  it('检测备份中缺失的图片资产', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'moliu-backup-missing-image-'))
    tempDirs.push(dir)
    const db = makeDb(join(dir, 'moliu.db'))
    const article = db.saveArticle({ rawMarkdown: '# 测试', source: 'manual', status: 'draft', materialIds: [], manualOutline: '' })
    const pack = db.saveVisualPack({ kind: 'manual', articleId: article.id, articleVersionId: article.currentVersionId, articleStatusSnapshot: 'draft', cover: { visual: '', prompt: '', overlayText: '' }, inlineImages: [], releaseImages: [], rawXml: '' })
    db.saveVisualAsset({ packId: pack.id, kind: 'cover', slot: 0, prompt: '', fileName: 'missing.png', source: 'imported' })
    await expect(new WorkspaceService(db, dir).createBackup()).rejects.toThrow('备份缺少图片')
  })

  it('数据库快照与后台文字任务并存时可用', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'moliu-backup-coexist-'))
    tempDirs.push(dir)
    const db = makeDb(join(dir, 'moliu.db'))
    const gate = new OperationGate()
    const runner = new TaskRunner(db, () => {}, gate)
    const workspace = new WorkspaceService(db, dir)

    const initial = db.saveArticle({ rawMarkdown: '# 初始文章\n\n内容 A', source: 'manual', status: 'draft', materialIds: [], manualOutline: '' })

    let releaseTask!: () => void
    const runningTask = runner.run({ domain: 'articles', origin: 'background' }, async () => {
      db.saveArticle({ rawMarkdown: '# 并发写入文章\n\n内容 B', source: 'manual', status: 'draft', materialIds: [], manualOutline: '' })
      await new Promise<void>((resolve) => { releaseTask = resolve })
      return 'done'
    })
    await new Promise((resolve) => setTimeout(resolve, 10))

    // 备份以非独占方式与运行中任务并存执行
    const backup = await gate.run(() => workspace.createBackup(), false, 'app:backup-create')
    expect(backup.path).toBeTruthy()
    const inspection = await workspace.inspectBackup({ bundleDir: backup.path })
    expect(inspection.articles).toBeGreaterThanOrEqual(1)

    releaseTask()
    await runningTask

    // 备份快照可正常恢复，且包含完整数据
    const restored = await coordinateBackupRestore({ bundleDir: backup.path }, {
      operationGate: gate,
      hasActiveWork: () => runner.hasActive(),
      cancelAllWork: () => { cancelAllGenerations() },
      waitForIdle: () => runner.waitForIdle(),
      restoreBackup: (input) => workspace.restoreBackup(input)
    })
    expect(restored.needsConfirmation).toBeFalsy()
    expect(db.getArticle(initial.id)?.rawMarkdown).toContain('初始文章')
  })
})
