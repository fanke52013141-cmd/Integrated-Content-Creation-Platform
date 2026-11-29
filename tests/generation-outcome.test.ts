import { describe, expect, it } from 'vitest'
import { generationOutcome } from '../src/main/services/generation-outcome.js'

describe('generationOutcome layout plan classification', () => {
  it('marks an empty layout plan (extractionMatched false) as failed', () => {
    const out = generationOutcome({ plan: { blocks: [] }, extractionMatched: false, warnings: [] }, false)
    expect(out.status).toBe('failed')
    expect(out.detail).toBe('模型未输出约定的排版方案')
  })

  it('keeps a matched layout plan as succeeded', () => {
    const out = generationOutcome({ plan: { blocks: [] }, extractionMatched: true, warnings: [] }, false)
    expect(out.status).toBe('succeeded')
  })

  it('cancellation takes precedence over empty plan', () => {
    const out = generationOutcome({ plan: {}, extractionMatched: false }, true)
    expect(out.status).toBe('cancelled')
  })

  it('does not affect non-layout results', () => {
    const out = generationOutcome({ articles: [{ id: 'a1' }], failed: [] }, false)
    expect(out.status).toBe('succeeded')
    expect(out.resultIds).toEqual(['a1'])
  })
})