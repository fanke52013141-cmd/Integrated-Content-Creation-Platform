import { useEffect, useRef } from 'react'

export function FlowPreviewFrame({ className, title, srcDoc }: {
  className: string
  title: string
  srcDoc: string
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
        frame.style.height = `${Math.max(1, Math.ceil(body.scrollHeight))}px`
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

  return <iframe ref={frameRef} className={className} title={title} sandbox="allow-same-origin" srcDoc={srcDoc} />
}
