import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf-8'),
    decryptString: (value: Buffer) => value.toString('utf-8')
  },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  BrowserWindow: class {},
  session: { fromPartition: vi.fn() }
}))

import { createAppContainer, type AppContainer } from '../src/main/composition-root.js'
import { GatewayError } from '../src/main/gateway/types.js'

const dirs: string[] = []
const containers: AppContainer[] = []
afterEach(() => {
  while (containers.length) containers.pop()!.dispose()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function build() {
  const dataPath = mkdtempSync(join(tmpdir(), 'moliu-container-'))
  dirs.push(dataPath)
  const broadcast = vi.fn()
  const container = createAppContainer({ dataPath, broadcast })
  containers.push(container)
  return { container, broadcast, dataPath }
}

describe('Composition_Root (Req 6.1)', () => {
  it('creates every service once, including the ones IPC used to create itself', () => {
    const { container, dataPath } = build()
    const { services } = container
    for (const name of ['titleDigestService', 'urlMaterials', 'contentImport', 'visualStudio', 'visualStudioQueue', 'articleGenerator', 'reviewService', 'wechatPublishService'] as const) {
      expect(services[name]).toBeTruthy()
    }
    expect(container.imagesDir).toBe(join(dataPath, 'images'))
    // 数据库已完成初始化：新库会预置 3 个默认评审角色
    expect(container.database.listReviewRoles()).toHaveLength(3)
  })

  it('runs tasks through the shared runner and broadcasts lifecycle events to the windows', async () => {
    const { container, broadcast } = build()
    let releaseTask!: () => void
    const running = container.taskRunner.run({ domain: 'articles' }, () => new Promise<{ articles: never[] }>((resolve) => { releaseTask = () => resolve({ articles: [] }) }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(container.hasActiveWork()).toBe(true)
    releaseTask()
    await running
    expect(container.hasActiveWork()).toBe(false)
    const statuses = broadcast.mock.calls.filter(([channel]) => channel === 'generation:events').map(([, event]) => (event as { status: string }).status)
    expect(statuses).toEqual(['started', 'done'])
  })

  it('treats an in-flight WeChat operation as active work', async () => {
    const { container } = build()
    let finish!: () => void
    const configuring = container.services.wechatPublishService.configure(() => new Promise<void>((resolve) => { finish = resolve }))
    expect(container.hasActiveWork()).toBe(true)
    finish()
    await configuring
    expect(container.hasActiveWork()).toBe(false)
  })

  it('dispose cancels running work, closes the database, and can be called twice', async () => {
    const { container } = build()
    const running = container.taskRunner.run({ domain: 'topics' }, (signal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new GatewayError('CancelledError', '已取消')), { once: true })
    })).catch((error: unknown) => error)
    await new Promise((resolve) => setTimeout(resolve, 0))
    container.dispose()
    expect(await running).toMatchObject({ kind: 'CancelledError' })
    expect(() => container.database.listArticles()).toThrow()
    expect(() => container.dispose()).not.toThrow()
    containers.splice(containers.indexOf(container), 1)
  })
})