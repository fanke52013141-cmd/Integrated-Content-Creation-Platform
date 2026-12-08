import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'

interface ErrorBoundaryProps {
  children: ReactNode
  /** 页面级边界：出错后回到哪里，而不是整页刷新 */
  onReset?(): void
}

interface ErrorBoundaryState {
  error: Error | null
  errorInfo: ErrorInfo | null
  /** 每次 "重试" 递增，用于强制子树重新挂载 */
  retryKey: number
  diagnosticOperation?: string
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, errorInfo: null, retryKey: 0 }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error }
  }

  override componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    // 写入状态供 UI 展示；同时输出到开发者控制台
    console.error('[ErrorBoundary]', error, errorInfo)
    this.setState({ errorInfo })
    void window.moliu?.app.reportRendererError?.().then(diagnosticOperation => {
      if (this.state.error === error) this.setState({ diagnosticOperation })
    }).catch(() => {})
  }

  private readonly handleReload = (): void => {
    if (this.props.onReset) this.setState({ error: null, errorInfo: null, retryKey: this.state.retryKey + 1 })
    else window.location.reload()
  }

  private readonly handleRetry = (): void => {
    this.setState((prev) => ({ error: null, errorInfo: null, retryKey: prev.retryKey + 1 }))
  }

  override render(): ReactNode {
    const { error, errorInfo, retryKey } = this.state

    if (!error) {
      return <Fragment key={retryKey}>{this.props.children}</Fragment>
    }

    const stack = errorInfo?.componentStack ?? error.stack ?? ''

    return (
      <div className="boot-screen error-state error-boundary-fallback">
        <span className="boot-mark">!</span>
        <h1>页面渲染出错</h1>
        <p className="error-boundary-message">{error.message}</p>
        {stack && (
          <details className="error-boundary-details">
            <summary>展开错误堆栈</summary>
            <pre>{stack.trim()}</pre>
          </details>
        )}
        <div className="error-boundary-actions">
          {this.state.diagnosticOperation && <button className="button secondary" onClick={() => {
            void window.moliu.app.exportDiagnostics(this.state.diagnosticOperation).catch(() => {})
          }}>导出本次诊断</button>}
          <button className="button secondary" onClick={this.handleRetry}>重试</button>
          <button className="button primary" onClick={this.handleReload}>重新加载应用</button>
        </div>
      </div>
    )
  }
}
