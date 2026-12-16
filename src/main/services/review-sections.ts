import { createHash } from 'node:crypto'
import type { ReviewRole } from '../../shared/contracts.js'

export type Part = 1 | 2
export interface ReviewSection {
  part: Part
  text: string
  label: string
}

/**
 * 仅为长稿提供一轮有界补救，不能因无穷二分而反复收费。优先在中间三分之一内
 * 找最靠近中点的章节、段落、句末；无天然边界时也不能漏字、断代理对或拆开 CRLF。
 */
export function splitReviewSections(markdown: string): ReviewSection[] {
  const middle = Math.floor(markdown.length / 2)
  if (markdown.length < 1000) return []
  let cut = middle
  for (const separator of [/\r?\n(?=#{1,6}\s)/g, /\r?\n\s*\r?\n/g, /[。！？.!?\n]/g]) {
    const candidates = [...markdown.matchAll(separator)].map(match => match.index + match[0].length)
      .filter(index => index >= markdown.length / 3 && index <= markdown.length * 2 / 3)
    if (candidates.length) {
      cut = candidates.reduce((best, next) => Math.abs(next - middle) < Math.abs(best - middle) ? next : best)
      break
    }
  }
  if (/[\uD800-\uDBFF]/.test(markdown[cut - 1]) || (markdown[cut - 1] === '\r' && markdown[cut] === '\n')) cut++
  const first = markdown.slice(0, cut), second = markdown.slice(cut)
  if (!first.trim() || !second.trim()) return []
  const line = (index: number) => markdown.slice(0, index).split('\n').length
  return [
    { part: 1, text: first, label: `第 1/2 段（原文第 1–${line(cut-1)} 行）` },
    { part: 2, text: second, label: `第 2/2 段（原文第 ${line(cut)}–${line(markdown.length)} 行）` }
  ]
}

/** 补审只允许在上次的相同分界和评审依据下继续，不能把旧意见算到新稿或新角色上。 */
export function reviewSignature(role: ReviewRole, account: string, evidence: string, parts: ReviewSection[], providerId: string, model: string): string {
  return createHash('sha256').update(JSON.stringify([
    role.id, role.name, role.systemPrompt, role.extractionTag, role.extractionOccurrence, role.dimensions,
    account, evidence, parts, providerId, model
  ])).digest('hex')
}
