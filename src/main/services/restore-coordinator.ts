import type { OperationGate } from './operation-gate.js'

export interface RestoreBackupInput {
  bundleDir: string
  confirmed?: boolean
}

export interface RestoreBackupResult {
  restoredImages: number
  needsConfirmation?: boolean
  message?: string
}

export interface RestoreCoordinatorDeps {
  operationGate: OperationGate
  hasActiveWork: () => boolean
  cancelAllWork: () => void
  waitForIdle: () => Promise<void>
  restoreBackup: (input: { bundleDir: string }) => Promise<{ restoredImages: number }>
}

const CONFIRM_MESSAGE = '当前有正在运行的后台或生成任务，恢复备份将取消全部在途任务并等待它们结束后再继续，确定要恢复吗？'

/**
 * 协调备份恢复与在途任务（Req 14.2, 14.3）：
 * - 若已有恢复在进行，直接拒绝；
 * - 若存在 Active_Work 且尚未确认，返回 needsConfirmation 提示，不动任何任务或数据；
 * - 用户确认后，取消全部在途任务并等待其结束，再通过 OperationGate 独占执行恢复。
 */
export async function coordinateBackupRestore(
  input: RestoreBackupInput,
  deps: RestoreCoordinatorDeps
): Promise<RestoreBackupResult> {
  if (deps.operationGate.isExclusive) {
    throw new Error('正在备份或恢复数据，请稍后再操作')
  }
  if (deps.hasActiveWork()) {
    if (!input.confirmed) {
      return { restoredImages: 0, needsConfirmation: true, message: CONFIRM_MESSAGE }
    }
    deps.cancelAllWork()
    await deps.waitForIdle()
  }
  return deps.operationGate.run(
    () => deps.restoreBackup({ bundleDir: input.bundleDir }),
    true,
    'app:backup-restore'
  )
}
