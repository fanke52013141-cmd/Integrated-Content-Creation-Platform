import { useEffect, useState } from 'react'
import { Database, DatabaseBackup, Download, FolderArchive, RotateCcw } from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { ModalBase } from '../components/ModalBase'
import { DiagnosticsPanel } from '../components/DiagnosticsPanel'
import { useConfirm } from '../components/useConfirm'
import type { ToastState } from '../components/Toast'
import { flushAllWorkDrafts, resetWorkDraftStore } from '../lib/work-drafts'
import { errorMessage } from '../lib'

const BACKUP_SCOPE = '包括已保存的作品和已本地暂存的正文。不含选题关键词、手填框架、改稿要求等临时输入。'
const RESTORE_WARNING = '当前数据将被替换，恢复前自动保留副本。如果备份缺少当前交付记录或核对结果，恢复会停止。恢复会清空选题关键词、手填框架和改稿要求等临时输入，请先复制留存。'

export interface RestoreReceipt {
  at: number
  images: number
  articles?: number
  drafts?: number
  warning?: string
}

export function DataPage({ showToast, restored, onRestored }: {
  showToast(toast: ToastState): void
  restored?: RestoreReceipt
  onRestored(receipt: RestoreReceipt): void
}): React.JSX.Element {
  const [path, setPath] = useState('')
  const [bundles, setBundles] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [reloadFailed, setReloadFailed] = useState(false)
  const needsRestart = Boolean(restored && (restored.warning || reloadFailed))
  const [inspection, setInspection] = useState<{ bundle: string; message: string } | null>(null)
  const { confirm, ConfirmPortal } = useConfirm()
  const load = async (): Promise<void> => {
    const [directory, backups] = await Promise.all([
      window.moliu.app.getDataPath(),
      window.moliu.app.listBackups()
    ])
    setPath(directory); setBundles(backups)
  }
  useEffect(() => {
    void load().catch(error => {
      setReloadFailed(true)
      showToast({ type: 'error', message: errorMessage(error) })
    })
  }, [])
  const backup = async (): Promise<void> => {
    setBusy(true)
    try { await flushAllWorkDrafts(); const result = await window.moliu.app.createBackup(); await load(); showToast({ type: 'success', message: `备份已创建：${result.path}` }) }
    catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setBusy(false) }
  }
  const runRestore = async (bundleDir: string): Promise<void> => {
    setRestoring(true)
    try {
      await flushAllWorkDrafts()
      let result = await window.moliu.app.restoreBackup({ bundleDir })
      if (result.needsConfirmation) {
        setRestoring(false)
        const ok = await confirm({
          title: '取消在途任务并恢复备份？',
          message: result.message || '当前有任务正在运行，恢复备份将取消全部在途任务后再继续。',
          danger: true,
          confirmLabel: '取消任务并恢复'
        })
        if (!ok) return
        setRestoring(true)
        result = await window.moliu.app.restoreBackup({ bundleDir, confirmed: true })
      }
      // 仅在主进程明确恢复成功后清理旧工作区；取消和失败不得清空用户输入。
      const receipt: RestoreReceipt = { at: Date.now(), images: result.restoredImages }
      try {
        for (const key of Object.keys(localStorage)) {
          if (/^moliu:(?:draft:|topic-|account-layout-working:|wizard-draft$|material-related-topic-id$|.*(?:selection|active-work|default-model))/.test(key)) localStorage.removeItem(key)
        }
        const [articles, drafts] = await Promise.all([
          window.moliu.articles.listSummaries({ limit: 1 }),
          window.moliu.articles.listSummaries({ limit: 1, dirtyOnly: true })
        ])
        receipt.articles = articles.total
        receipt.drafts = drafts.total
      } catch (error) {
        receipt.warning = errorMessage(error)
      } finally {
        resetWorkDraftStore()
        onRestored(receipt)
      }
    } finally { setRestoring(false) }
  }
  const portable = async (importing: boolean): Promise<void> => {
    setBusy(true)
    try {
      if (importing) {
        const selected = await window.moliu.app.selectPortableBackup()
        if (!selected) return
        if (await confirm({ title: '核对外部备份并恢复？', message: selected.summary + ' ' + RESTORE_WARNING, danger: true, confirmLabel: '恢复备份' })) {
          await runRestore(selected.bundleDir)
        }
        return
      } else { await flushAllWorkDrafts(); const result = await window.moliu.app.exportPortableBackup(); if (result.path) showToast({ type: 'success', message: `可携带备份已导出：${result.path}（不含密钥）` }) }
      await load()
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setBusy(false) }
  }
  const restore = async (bundleDir: string): Promise<void> => {
    if (!(await confirm({ title: '恢复这份备份？', message: RESTORE_WARNING, danger: true, confirmLabel: '恢复备份' }))) return
    setBusy(true)
    try { await runRestore(bundleDir) }
    catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setBusy(false) }
  }
  const inspect = async (bundleDir: string): Promise<void> => {
    setBusy(true); setInspection(null)
    try {
      const result = await window.moliu.app.inspectBackup({ bundleDir })
      setInspection({ bundle: bundleDir, message: `数据库与清单中的 ${result.images} 张图片校验通过；记录 ${result.articles ?? '未知'} 篇文章，${result.credentialsIncluded ? '包含本机加密凭证' : '不含密钥'}。未执行恢复演练。` })
    } catch (error) { setInspection({ bundle: bundleDir, message: `检查未通过：${errorMessage(error)}。未修改当前数据。` }) }
    finally { setBusy(false) }
  }
  return <div className="page data-page">
    <PageHeader title="数据与备份" actions={<button className="button primary" disabled={busy} onClick={() => void backup()}><Download size={16} />{busy ? '正在处理…' : '立即备份'}</button>} />
    <div className="data-workspace page-workspace">
      <section className="panel data-history">
        <header className="data-section-heading"><div><h3>本地备份记录</h3><p>{BACKUP_SCOPE}</p></div><span className="badge neutral">{bundles.length} 份</span></header>
        {restored && (needsRestart
          ? <p className="inline-alert" role="alert">备份已经写入，但重新读取工作区失败。请关闭应用后重新打开，不要重复恢复。{restored.warning}</p>
          : <p className="micro-copy" role="status">上次恢复：{new Date(restored.at).toLocaleString('zh-CN', { hour12: false })} · {restored.articles} 篇文章（含 {restored.drafts} 篇本地暂存） · {restored.images} 张图片</p>)}
        {bundles.length ? <div className="data-backup-list">{bundles.map(bundle => <article key={bundle} className="data-backup-row"><span className="data-file-icon"><DatabaseBackup size={20} /></span><div><strong>{bundle.split(/[\\/]/).pop()}</strong><small>本地备份{inspection?.bundle === bundle && <span role="status"> · {inspection.message}</span>}</small></div><button className="button ghost compact" disabled={busy} onClick={() => void inspect(bundle)}>检查</button><button className="button secondary compact" disabled={busy || needsRestart} onClick={() => void restore(bundle)}><RotateCcw size={16} />恢复</button></article>)}</div> : <div className="data-empty"><Database size={24} /><h3>还没有本地备份</h3><p>要备份文章、图片和配置，点击右上角“立即备份”创建。</p></div>}
      </section>
      <aside className="data-sidebar">
        <DiagnosticsPanel />
        <section className="panel data-storage"><h3>本地存储路径</h3><code>{path || '正在读取…'}</code></section>
        <section className="panel data-transfer"><h3>备份迁移</h3><small>导出文件不包含模型访问密钥。</small><button className="button secondary" disabled={busy} onClick={() => void portable(false)}><Download size={16} />导出到外部目录</button><button className="button secondary" disabled={busy || needsRestart} onClick={() => void portable(true)}><FolderArchive size={16} />选择外部备份并核对</button></section>
      </aside>
    </div>
    <ModalBase open={restoring} onClose={() => {}} closeOnOverlay={false} titleId="backup-restoring-title">
      <h2 id="backup-restoring-title">正在恢复备份</h2>
      <p role="status">正在核对数据并重新打开工作区，请勿关闭应用。</p>
    </ModalBase>
    {ConfirmPortal}
  </div>
}
