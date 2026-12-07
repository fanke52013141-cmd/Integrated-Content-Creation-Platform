import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'

interface ErrorBoundaryProps {
  children: ReactNode
  /** 页面级边界：出错后回到哪里，而不是整页刷新 */
  onReset?(): void
}

interface ErrorBoundaryState {
  error: Error | null
  /** 每次 "重试" 递增，用于强制子树重新挂载 */
  retryKey: number
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, retryKey: 0 }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error }
  }

  override componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, errorInfo)
  }

  private readonly handleReload = (): void => {
    if (this.props.onReset) this.setState({ error: null, retryKey: this.state.retryKey + 1 })
    else window.location.reload()
  }

  private readonly handleRetry = (): void => {
    this.setState((prev) => ({ error: null, retryKey: prev.retryKey + 1 }))
  }

  override render(): ReactNode {
    const { error, retryKey } = this.state

    if (!error) {
      return <Fragment key={retryKey}>{this.props.children}</Fragment>
    }

    return (
      <div className="boot-screen error-state error-boundary-fallback">
        <span className="boot-mark">!</span>
        <h1>暂时无法打开此页面</h1>
        <p>可以重试当前页面，或重新加载应用。</p>
        <div className="error-boundary-actions">
          <button className="button secondary" onClick={this.handleRetry}>重试</button>
          <button className="button primary" onClick={this.handleReload}>重新加载应用</button>
        </div>
      </div>
    )
  }
}
