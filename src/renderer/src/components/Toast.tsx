import { CheckCircle2, CircleAlert, Info, TriangleAlert, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useEffect, useState } from 'react'

export interface ToastState {
  type: 'success' | 'error' | 'info' | 'warning'
  message: string
  /** 可选的就近出口：点了动作即视为处理完毕，通知随之关闭 */
  action?: { label: string; onClick(): void }
}

export interface ToastItem extends ToastState {
  id: number
}

const toastConfig = {
  success: { icon: CheckCircle2, label: '成功' },
  error: { icon: CircleAlert, label: '错误' },
  info: { icon: Info, label: '提示' },
  warning: { icon: TriangleAlert, label: '警告' }
} as const

/**
 * 可堆叠通知：所有类型都会自动消失（错误 8s、警告 6s、其余 4.5s，见 App），
 * 同文案重复触发时只刷新已有的一条，不再无限叠挂。
 * 同时最多渲染最近 4 条：连环操作（生成+保存+锁定）会瞬间叠出多条同类通知，
 * 统计型的旧条目没有阅读价值，只保留最新的几条让当前结果可见。
 */
const MAX_VISIBLE_TOASTS = 4

export function Toast({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss(id: number): void }): React.JSX.Element | null {
  const [modalTarget, setModalTarget] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const update = (): void => {
      const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]:not([inert])')
      setModalTarget(dialogs.length ? dialogs[dialogs.length - 1].querySelector<HTMLElement>('.modal-toast-slot') : document.querySelector<HTMLElement>('.global-toast-slot'))
    }
    update()
    const observer = new MutationObserver(update)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] })
    return () => observer.disconnect()
  }, [])
  if (!toasts.length) return null
  const important = (toast: ToastItem): boolean => toast.type === 'error' || toast.type === 'warning' || Boolean(toast.action)
  const critical = toasts.filter(important).slice(-MAX_VISIBLE_TOASTS)
  const latestRoutine = toasts.filter(toast => !important(toast)).at(-1)
  const visible = latestRoutine && critical.length < MAX_VISIBLE_TOASTS
    ? [...critical, latestRoutine].sort((a, b) => a.id - b.id)
    : critical
  return createPortal(
    <div className="toast-stack">
      {visible.map((toast) => {
        const config = toastConfig[toast.type]
        const Icon = config.icon
        return (
          <div
            key={toast.id}
            className={`toast ${toast.type}`}
            role={toast.type === 'error' || toast.type === 'warning' ? 'alert' : 'status'}
            aria-live={toast.type === 'error' || toast.type === 'warning' ? 'assertive' : 'polite'}
            aria-atomic="true"
            aria-label={`${config.label}：${toast.message}`}
          >
            <Icon size={20} />
            <span className="toast-body">{toast.message}</span>
            {toast.action && (
              <button
                className="text-button toast-action"
                onClick={() => { toast.action?.onClick(); onDismiss(toast.id) }}
              >
                {toast.action.label}
              </button>
            )}
            <button className="icon-button" onClick={() => onDismiss(toast.id)} aria-label="关闭通知">
              <X size={16} />
            </button>
          </div>
        )
      })}
    </div>,
    modalTarget ?? document.body
  )
}
