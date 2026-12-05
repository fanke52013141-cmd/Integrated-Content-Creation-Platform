/** Stable identifiers shared by the preview picker and the main process. */
export const WECHAT_LAYOUT_SAMPLE_OPTIONS = [
  { value: 'short-explainer', label: '兼容样稿 · 短科普' },
  { value: 'step-tutorial', label: '兼容样稿 · 实操教程' },
  { value: 'charts-analysis', label: '兼容样稿 · 图表长文' }
] as const

export type WechatLayoutSampleId = typeof WECHAT_LAYOUT_SAMPLE_OPTIONS[number]['value']
