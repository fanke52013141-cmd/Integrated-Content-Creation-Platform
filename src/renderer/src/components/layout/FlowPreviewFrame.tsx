import { useEffect, useRef, type ReactEventHandler } from 'react'

export function FlowPreviewFrame({ className, title, srcDoc, onLoad }: {
  className: string
  title: string
  srcDoc: string
  onLoad?: ReactEventHandler<HTMLIFrameElement>
}): React.JSX.Element {
  const frameRef = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    let observer: ResizeObserver | undefined
    function connect() {
      observer?.disconnect()
      const body = frame?.contentDocument?.body
      if (!frame || !body) return
      // Include the first and last paragraph margins in the measured body.
      body.style.display = 'flow-root'
      const fit = () => {
        // 缩放后的 iframe 会把小数像素向下取整。多留一像素，避免长文偶发
        // 纵向滚动条占用正文宽度、重新换行并触发反复测量。
        const height = Math.max(body.scrollHeight, body.getBoundingClientRect().height)
        // 过宽的表格仍需横向查看；把系统横向滚动条的高度算在正文之外。
        const scrollbar = Math.max(0, (frame.contentWindow?.innerHeight ?? 0) - body.ownerDocument.documentElement.clientHeight)
        frame.style.height = `${Math.ceil(height) + 1 + scrollbar}px`
      }
      fit()
      observer = new ResizeObserver(fit)
      observer.observe(body)
    }
    frame.addEventListener('load', connect)
    connect()
    return () => {
      frame.removeEventListener('load', connect)
      observer?.disconnect()
    }
  }, [srcDoc])

  return <iframe ref={frameRef} className={className} title={title} sandbox="allow-same-origin" onLoad={onLoad} srcDoc={srcDoc} />
}
