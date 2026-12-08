const fields = {
  publishTitle: '发布标题', author: '作者', digest: '摘要', contentSourceUrl: '原文链接',
  appId: '公众号', coverAssetId: '封面图片', thumbMediaId: '封面素材标识'
} as const

export async function confirmPublishImport(
  articleId: string | undefined,
  values: Record<string, string> | undefined,
  mapping: Record<string, string>,
  confirm: (options: { title: string; message: string; confirmLabel: string }) => Promise<boolean>
): Promise<Record<string, string>> {
  if (!articleId || !values) return {}
  const existing = await window.moliu.publishing.getForm(articleId)
  if (!existing) return {}
  const incoming = Object.fromEntries(Object.entries(values).map(([key, value]) => [mapping[key] ?? key, value]))
  const replacements: Record<string, string> = {}
  for (const [key, label] of Object.entries(fields) as Array<[keyof typeof fields, string]>) {
    const current = existing[key]
    const value = incoming[key]
    if (current && value !== undefined && current !== value && await confirm({
      title: `替换${label}？`,
      message: `当前值：${current}\n导入值：${value || '空值'}\n取消将保留当前值。`,
      confirmLabel: '采用导入值'
    })) replacements[key] = current
  }
  return replacements
}
