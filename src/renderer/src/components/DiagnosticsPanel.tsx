import { useState } from 'react'
import { X } from 'lucide-react'
import type { DiagnosticReport } from '../../../shared/diagnostics'
import { errorMessage } from '../lib'
import { ModalBase } from './ModalBase'

const phaseLabels: Record<string, string> = {
  session: '应用启动', renderer: '页面渲染', preview: '解析预览', commit: '提交导入',
  'pending-save': '保存暂存', 'pending-restore': '读取暂存', 'pending-complete': '继续办理', layout: '生成排版稿'
}
const outcomes: Record<string, string> = {
  started: '开始', completed: '完成', failed: '失败', partial: '部分完成',
  'rolled-back': '已回滚', cancelled: '已取消', interrupted: '已中断'
}

export function DiagnosticsPanel(): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [report, setReport] = useState<DiagnosticReport>()
  const [operation, setOperation] = useState('')
  const [viewedOperation, setViewedOperation] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true)
    setStatus('')
    try { await action() }
    catch (error) { setStatus(errorMessage(error)) }
    finally { setBusy(false) }
  }

  async function load(filter?: string): Promise<void> {
    setReport(undefined)
    const next = await window.moliu.app.readDiagnostics(filter)
    setViewedOperation(filter)
    setReport(next)
  }

  return <section className="panel data-transfer">
    <h3>本地诊断</h3>
    <button className="button secondary compact" onClick={() => {
      setOpen(true)
      setOperation('')
      void run(() => load())
    }}>查看诊断</button>
    <ModalBase open={open} onClose={() => { if (!busy) setOpen(false) }} titleId="diagnostics-title" className="diagnostics-panel" scrollBody>
      <header>
        <h2 id="diagnostics-title">本地诊断</h2>
        <button className="icon-button" aria-label="关闭本地诊断" disabled={busy} onClick={() => setOpen(false)}><X size={18} /></button>
      </header>
      <section className="diagnostics-content">
        <p>诊断记录保存在本机。报告包含应用版本、操作阶段、处理数量和状态。</p>
        <form onSubmit={event => {
          event.preventDefault()
          void run(() => load(operation.trim() || undefined))
        }}>
          <label className="field">操作编号<input value={operation} onChange={event => setOperation(event.target.value)} maxLength={36} placeholder="留空查看最近 200 条事件" /></label>
          <button className="button secondary" disabled={busy}>查询</button>
        </form>
        {report && <>
          <p role="status">{report.events.length} 条事件{report.droppedEvents ? `，本次会话丢弃 ${report.droppedEvents} 条` : ''}{report.storageAvailable ? '' : '，日志存储不可用'}</p>
          <ol>
            {report.events.slice().reverse().map(event => <li key={`${event.session}:${event.sequence}`}>
              {new Date(event.at).toLocaleTimeString()} · {event.phase === 'session' && event.code === 'PROCESS_ERROR' ? '进程异常' : phaseLabels[event.phase] ?? event.phase} · {outcomes[event.outcome] ?? event.outcome}
              {event.stage && ` · ${event.stage}`}{event.code && ` · ${event.code}`}
              {event.succeeded !== undefined && ` · 成功 ${event.succeeded}`}
              {event.failed !== undefined && ` · 失败 ${event.failed}`}
              <button className="text-button" type="button" disabled={busy} onClick={() => {
                setOperation(event.operation)
                void run(() => load(event.operation))
              }}>{event.operation}</button>
            </li>)}
          </ol>
        </>}
        {status && <p role="status">{status}</p>}
      </section>
      <footer>
        <button className="button secondary" disabled={busy} onClick={() => setOpen(false)}>关闭</button>
        <button className="button primary" disabled={busy || !report} onClick={() => void run(async () => {
          if (await window.moliu.app.exportDiagnostics(viewedOperation)) setStatus('诊断报告已导出')
        })}>导出诊断报告</button>
      </footer>
    </ModalBase>
  </section>
}
