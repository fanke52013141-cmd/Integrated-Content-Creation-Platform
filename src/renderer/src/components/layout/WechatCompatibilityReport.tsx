import { useState } from 'react'
import type { ArticleLayout, LayoutViolation } from '../../../../shared/contracts'
import type { LayoutRenderIssue } from '../../../../shared/render-measure'
import { errorMessage } from '../../lib'

type CheckResult = {
  format: PromiseSettledResult<LayoutViolation[]>
  rendering: PromiseSettledResult<LayoutRenderIssue[]>
}

export function WechatCompatibilityReport({ layout }: { layout: ArticleLayout }): React.JSX.Element {
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<CheckResult>()
  const sources = [...layout.html.matchAll(/<img\b[^>]*\ssrc\s*=\s*["']([^"']*)["']/gi)].map((match) => match[1])
  const embeddedCount = sources.filter((src) => /^data:image\//i.test(src)).length
  const localCount = sources.filter((src) => src.startsWith('moliu-asset://')).length
  const formatIssues = result?.format.status === 'fulfilled' ? result.format.value : []
  const renderIssues = result?.rendering.status === 'fulfilled' ? result.rendering.value : []

  async function check(): Promise<void> {
    setPending(true)
    setResult(undefined)
    try {
      const [format, rendering] = await Promise.allSettled([
        window.moliu.layouts.checkWechatOutput(layout.id),
        window.moliu.layouts.renderCheck(layout.id)
      ])
      setResult({ format, rendering })
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="layout-compatibility">
      <div className="inline-section-heading">公众号兼容检查</div>
      <div className="layout-compatibility-report">
        <p>检查当前已生成稿件的正文 HTML 和 375px 渲染。公众号保存重开及手机预览需另行核对。</p>
        <button type="button" className="button secondary compact" disabled={pending} onClick={() => void check()}>
          {pending ? '正在检查…' : '检查这份排版稿'}
        </button>
        <div role="status" aria-live="polite">
          {result && <>
            <p>
              {result.format.status === 'rejected' ? `格式检查未完成：${errorMessage(result.format.reason)}`
                : `格式检查发现 ${formatIssues.filter((issue) => issue.level === 'error').length} 项错误、${formatIssues.filter((issue) => issue.level === 'warn').length} 项提醒。`}
            </p>
            <p>
              {result.rendering.status === 'rejected' ? `渲染检查未完成：${errorMessage(result.rendering.reason)}`
                : `375px 渲染发现 ${renderIssues.length} 项溢出或叠字问题。`}
            </p>
            {(formatIssues.length > 0 || renderIssues.length > 0) && (
              <ul>
                {formatIssues.map((issue, index) => (
                  <li key={`${issue.rule}-${index}`}>
                    <strong>{issue.level === 'error' ? '错误' : '提醒'}</strong> · {issue.message}
                    {issue.hint && <p>{issue.hint}</p>}
                  </li>
                ))}
                {renderIssues.map((issue, index) => (
                  <li key={`${issue.rule}-${index}`}>
                    <strong>渲染</strong> · {issue.message}
                    {issue.hint && <p>{issue.hint}</p>}
                  </li>
                ))}
              </ul>
            )}
          </>}
        </div>
        <dl>
          <dt>复制图文</dt>
          <dd>粘贴到公众号后台后，保存并重新打开草稿，核对图片和装饰。外部图片可先导入心流，或使用「复制正文，手动插图」。</dd>
          <dt>推送草稿箱</dt>
          <dd>通过公众号连接上传正文图片并核对封面。{localCount > 0 && `当前有 ${localCount} 张本地素材需要上传。`}
            {embeddedCount > 0 && `当前 ${embeddedCount} 张内嵌图片不支持 API 推送。请先导入为素材，或改用复制通道。`}
          </dd>
        </dl>
      </div>
    </section>
  )
}
