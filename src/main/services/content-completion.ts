import type { ContentCompletion } from '../../shared/contracts.js'

export function contentCompletion(content: string, finishReason?: string): ContentCompletion {
  if (!content.trim()) return 'invalid'
  // 部分中转会返回大写的结束原因（如 MAX_TOKENS / STOP），统一按小写比较，避免把截断稿误当成完整稿
  const reason = finishReason?.trim().toLowerCase()
  if (reason === 'length' || reason === 'max_tokens') return 'truncated'
  if (reason === 'content_filter' || reason === 'refusal') return 'blocked'
  if (reason === 'stop' || reason === 'end_turn') return 'complete'
  return 'unverified'
}

export const completionMessage: Record<ContentCompletion, string> = {
  complete: '', truncated: '输出达到长度上限，内容已保留，请续写或人工补完',
  interrupted: '生成已中断，已收到的内容仍可恢复', blocked: '模型拒绝或过滤了内容，请调整要求',
  unverified: '供应商未返回正常结束标记，请检查内容完整性后另存为草稿', invalid: '模型未返回可用成稿'
}
