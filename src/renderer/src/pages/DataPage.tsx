import { useEffect, useState } from 'react'
import { BarChart3, Database, DatabaseBackup, Download, FolderArchive, RotateCcw } from 'lucide-react'
import { GENERATION_DOMAIN_LABELS, type UsageLedgerSummary } from '../../../shared/contracts'
import { PageHeader } from '../components/PageHeader'
import { useConfirm } from '../components/useConfirm'
import type { ToastState } from '../components/Toast'
import { errorMessage } from '../lib'

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`
  return String(count)
}

function formatUsd(amount: number): string {
  if (!amount) return '$0.00'
  return amount < 0.01 ? `$${amount.toFixed(4)}` : `$${amount.toFixed(2)}`
}

export function DataPage({ showToast }: { showToast(toast: ToastState): void }): React.JSX.Element {
  const [path, setPath] = useState('')
  const [bundles, setBundles] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [inspection, setInspection] = useState<{ bundle: string; message: string } | null>(null)
  const [days, setDays] = useState<7 | 30 | 90>(30)
  const [ledger, setLedger] = useState<UsageLedgerSummary | null>(null)
  const [pricing, setPricing] = useState<{ inputPerMillion: number; outputPerMillion: number }>({ inputPerMillion: 0, outputPerMillion: 0 })
  const [savingPricing, setSavingPricing] = useState(false)
  const { confirm, ConfirmPortal } = useConfirm()
  const load = async (): Promise<void> => {
    const [directory, backups, nextPricing] = await Promise.all([
      window.moliu.app.getDataPath(),
      window.moliu.app.listBackups(),
      window.moliu.settings.getTextPricing().catch(() => ({ inputPerMillion: 0, outputPerMillion: 0 }))
    ])
    setPath(directory); setBundles(backups); setPricing(nextPricing)
  }
  useEffect(() => { void load().catch(error => showToast({ type: 'error', message: errorMessage(error) })) }, [])
  useEffect(() => {
    let alive = true
    void window.moliu.app.getUsageLedger(days)
      .then((result) => { if (alive) setLedger(result) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [days])
  const savePricing = async (next: { inputPerMillion: number; outputPerMillion: number }): Promise<void> => {
    setPricing(next)
    setSavingPricing(true)
    try {
      await window.moliu.settings.saveTextPricing(next)
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setSavingPricing(false)
    }
  }
  const estimatedTextCostUsd = ledger
    ? (ledger.totals.promptTokens / 1_000_000) * pricing.inputPerMillion + (ledger.totals.completionTokens / 1_000_000) * pricing.outputPerMillion
    : 0
  const totalEstimatedUsd = (ledger?.totals.recordedCostUsd ?? 0) + estimatedTextCostUsd
  const successRate = ledger && ledger.totals.calls > 0
    ? Math.round((ledger.totals.successCalls / ledger.totals.calls) * 100)
    : 0
  const backup = async (): Promise<void> => {
    setBusy(true)
    try { const result = await window.moliu.app.createBackup(); await load(); showToast({ type: 'success', message: `备份已创建：${result.path}` }) }
    catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setBusy(false) }
  }
  const runRestore = async (bundleDir: string): Promise<boolean> => {
    const first = await window.moliu.app.restoreBackup({ bundleDir })
    if (first.needsConfirmation) {
      const ok = await confirm({
        title: '取消在途任务并恢复备份？',
        message: first.message || '当前有任务正在运行，恢复备份将取消全部在途任务后再继续。',
        danger: true,
        confirmLabel: '取消任务并恢复'
      })
      if (!ok) return false
      await window.moliu.app.restoreBackup({ bundleDir, confirmed: true })
    }
    reloadAfterRestore()
    return true
  }
  const portable = async (importing: boolean): Promise<void> => {
    setBusy(true)
    try {
      if (importing) {
        const selected = await window.moliu.app.selectPortableBackup()
        if (!selected) return
        if (await confirm({ title: '核对外部备份并恢复？', message: selected.summary + ' 当前数据将被替换，恢复前自动保留副本。', danger: true, confirmLabel: '恢复备份' })) {
          await runRestore(selected.bundleDir)
        }
      } else { const result = await window.moliu.app.exportPortableBackup(); if (result.path) showToast({ type: 'success', message: `可携带备份已导出：${result.path}（不含密钥）` }) }
      await load()
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setBusy(false) }
  }
  const reloadAfterRestore = (): void => {
    for (const key of Object.keys(localStorage)) if (key.startsWith('moliu:draft:') || key.startsWith('moliu:topic-') || /moliu:.*(?:selection|active-work|default-model)/.test(key)) localStorage.removeItem(key)
    window.location.reload()
  }
  const restore = async (bundleDir: string): Promise<void> => {
    if (!(await confirm({ title: '恢复这份备份？', message: '当前数据会被备份内容替换（失败自动回退，恢复前保留副本）。请先保存正在编辑的正文。', danger: true, confirmLabel: '恢复备份' }))) return
    setBusy(true)
    try {
      const restored = await runRestore(bundleDir)
      if (!restored) setBusy(false)
    }
    catch (error) { showToast({ type: 'error', message: errorMessage(error) }); setBusy(false) }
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
    <PageHeader title="数据备份" actions={<button className="button primary" disabled={busy} onClick={() => void backup()}><Download size={16} />{busy ? '正在处理…' : '立即备份'}</button>} />
    <div className="data-workspace page-workspace">
      <section className="panel data-history">
        <header className="data-section-heading"><div><h3>本地备份记录</h3></div><span className="badge neutral">{bundles.length} 份</span></header>
        {bundles.length ? <div className="data-backup-list">{bundles.map(bundle => <article key={bundle} className="data-backup-row"><span className="data-file-icon"><DatabaseBackup size={20} /></span><div><strong>{bundle.split(/[\\/]/).pop()}</strong><small>本地备份{inspection?.bundle === bundle && <span role="status"> · {inspection.message}</span>}</small></div><button className="button ghost compact" disabled={busy} onClick={() => void inspect(bundle)}>检查</button><button className="button secondary compact" disabled={busy} onClick={() => void restore(bundle)}><RotateCcw size={16} />恢复</button></article>)}</div> : <div className="data-empty"><Database size={24} /><h3>还没有本地备份</h3><p>备份包含文章、图片和配置的完整副本，点击右上角“立即备份”创建。</p></div>}
      </section>
      <aside className="data-sidebar">
        <section className="panel data-storage"><h3>本地存储路径</h3><code>{path || '正在读取…'}</code></section>
        <section className="panel data-transfer"><h3>备份迁移</h3><button className="button secondary" disabled={busy} onClick={() => void portable(false)}><Download size={16} />导出到外部目录</button><button className="button secondary" disabled={busy} onClick={() => void portable(true)}><FolderArchive size={16} />选择外部备份并核对</button></section>
      </aside>
      <section className="panel data-ledger" aria-label="模型用量与成本账本">
        <header className="data-section-heading">
          <div>
            <h3><BarChart3 size={16} style={{ verticalAlign: '-2px', marginRight: 6 }} />模型用量与成本账本</h3>
            <p>汇总各阶段 AI 调用次数、Token 消耗与估算费用，便于打磨提示词与控制单篇成本。</p>
          </div>
          <div className="data-ledger-range" role="group" aria-label="统计周期">
            {([7, 30, 90] as const).map((windowDays) => (
              <button
                key={windowDays}
                type="button"
                className={`button compact ${days === windowDays ? 'primary' : 'ghost'}`}
                aria-pressed={days === windowDays}
                onClick={() => setDays(windowDays)}
              >
                近 {windowDays} 天
              </button>
            ))}
          </div>
        </header>
        <div className="data-ledger-kpis">
          <div className="data-kpi">
            <span>总调用次数</span>
            <strong>{ledger?.totals.calls ?? 0}</strong>
            <small>{ledger?.totals.calls ? `成功率 ${successRate}% · 失败 ${ledger.totals.failedCalls}` : '尚无调用记录'}</small>
          </div>
          <div className="data-kpi">
            <span>Token 消耗</span>
            <strong>{formatTokens(ledger?.totals.totalTokens ?? 0)}</strong>
            <small>输入 {formatTokens(ledger?.totals.promptTokens ?? 0)} · 输出 {formatTokens(ledger?.totals.completionTokens ?? 0)}</small>
          </div>
          <div className="data-kpi">
            <span>平均响应耗时</span>
            <strong>{ledger?.totals.avgLatencyMs ? `${(ledger.totals.avgLatencyMs / 1000).toFixed(1)}s` : '—'}</strong>
            <small>基于近 {days} 天成功与失败记录</small>
          </div>
          <div className="data-kpi">
            <span>估算总成本</span>
            <strong>{formatUsd(totalEstimatedUsd)}</strong>
            <small>已记录生图 {formatUsd(ledger?.totals.recordedCostUsd ?? 0)} + 文本估算 {formatUsd(estimatedTextCostUsd)}</small>
          </div>
        </div>
        <div className="data-ledger-pricing">
          <label>
            <span>文本输入单价（$/百万 Token）</span>
            <input
              type="number"
              min="0"
              step="0.1"
              disabled={savingPricing}
              value={pricing.inputPerMillion}
              onChange={(event) => void savePricing({ ...pricing, inputPerMillion: Math.max(0, Number(event.target.value) || 0) })}
            />
          </label>
          <label>
            <span>文本输出单价（$/百万 Token）</span>
            <input
              type="number"
              min="0"
              step="0.1"
              disabled={savingPricing}
              value={pricing.outputPerMillion}
              onChange={(event) => void savePricing({ ...pricing, outputPerMillion: Math.max(0, Number(event.target.value) || 0) })}
            />
          </label>
        </div>
        {ledger && ledger.byModel.length > 0 ? (
          <div className="data-ledger-table-wrap">
            <table className="data-ledger-table">
              <thead>
                <tr>
                  <th>模型</th>
                  <th>调用（成功 / 失败）</th>
                  <th>Token（输入 / 输出）</th>
                  <th>平均耗时</th>
                  <th>费用（记录 / 估算）</th>
                </tr>
              </thead>
              <tbody>
                {ledger.byModel.map((row) => {
                  const rowTextEst = (row.promptTokens / 1_000_000) * pricing.inputPerMillion + (row.completionTokens / 1_000_000) * pricing.outputPerMillion
                  return (
                    <tr key={`${row.providerId ?? 'none'}:${row.model}`}>
                      <td><strong>{row.model}</strong><small>{row.providerName}</small></td>
                      <td>{row.calls}（{row.successCalls} / {row.failedCalls}）</td>
                      <td>{formatTokens(row.totalTokens)}（{formatTokens(row.promptTokens)} / {formatTokens(row.completionTokens)}）</td>
                      <td>{row.avgLatencyMs ? `${(row.avgLatencyMs / 1000).toFixed(1)}s` : '—'}</td>
                      <td>{formatUsd(row.recordedCostUsd + rowTextEst)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="data-ledger-empty">近 {days} 天还没有模型调用记录。跑完第一篇文章后，这里会按模型与环节展示真实耗时与成本。</p>}
        {ledger && ledger.byStage.length > 0 && (
          <div className="data-ledger-stages">
            <span className="data-ledger-stages-label">各环节任务：</span>
            {ledger.byStage.map((stage) => (
              <span key={stage.domain} className="badge neutral">
                {GENERATION_DOMAIN_LABELS[stage.domain] ?? stage.domain} {stage.completedTasks}/{stage.totalTasks}
              </span>
            ))}
          </div>
        )}
      </section>
    </div>
    {ConfirmPortal}
  </div>
}
