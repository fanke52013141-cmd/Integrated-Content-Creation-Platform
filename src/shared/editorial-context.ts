import type { Framework, FrameworkSection } from './contracts.js'
import { disambiguateOptions } from './creation-state.js'
import { escapeXml } from './domain.js'

/** 可先存骨架；只有每章都完整的框架才能锁定、交给写作模型。 */
export function frameworkIssue(sections: FrameworkSection[]): string {
  if (!sections.length) return '请至少填写一个框架章节'
  const missing = sections.filter(section => !section.name.trim() || !section.content.trim())
  return missing.length
    ? `框架尚有 ${missing.length} 个空章节，请先填写「${missing[0].name || '未命名章节'}」等内容后再继续`
    : ''
}

export function frameworkTitle(framework: Framework): string {
  const title = framework.sections.find(section => /^(标题|题目|主标题)$/.test(section.name))?.content.trim()
  return (title || framework.manualTopic.trim() || framework.sections.find(s => s.content.trim())?.content.trim() || '未命名框架')
    .replace(/\s+/g, ' ').slice(0, 100)
}

/** 手写使用可直接编辑的 Markdown。不复用发送给模型的 XML，也不把补充提纲遗留在关闭的弹窗中。 */
export function manualArticleMarkdown(framework: Framework | undefined, manualOutline: string): string {
  const extra = manualOutline.trim()
  if (!framework) return extra || '# 未命名文章'
  const title = framework.sections.find(section => /^(标题|题目|主标题)$/.test(section.name) && section.content.trim())
  const parts = ['# ' + (title?.content.trim() || framework.manualTopic.trim() || '未命名文章')]
  for (const section of framework.sections) {
    if (section !== title) parts.push('## ' + section.name.trim(), section.content.trim())
  }
  if (extra) parts.push('## 补充提纲', extra)
  return parts.join('\n\n')
}

export function frameworkOptions(frameworks: Framework[]) {
  return disambiguateOptions(frameworks.map(framework => ({
    value: framework.id,
    label: frameworkTitle(framework),
    hint: [
      framework.importSource ? '导入' : framework.model ? 'AI' : '手动',
      'V' + framework.versionCount,
      frameworkIssue(framework.sections) ? '待补全' : framework.status === 'locked' ? '已锁定' : '草稿'
    ].join(' · '),
    distinct: framework.id.slice(0, 6)
  })))
}

/** 只有明确勾选的素材才跨框架保留；取消勾选的继承项仅在当前框架生效。 */
export function writingMaterials(
  inherited: string[], added: string[], excluded: string[], available: Set<string>
): Set<string> {
  return new Set([...inherited.filter(id => !excluded.includes(id)), ...added].filter(id => available.has(id)))
}

export function writingOutline(frameworkXml: string | undefined, manual: string): string {
  const text = manual.trim()
  if (!text) return frameworkXml ?? ''
  const tag = frameworkXml ? '手动补充提纲' : '手动框架'
  const manualXml = `<${tag}>\n${escapeXml(text)}\n</${tag}>`
  return frameworkXml ? `${frameworkXml}\n\n请结合以下补充提纲写作；与原框架冲突时以补充提纲为准。\n${manualXml}` : manualXml
}
