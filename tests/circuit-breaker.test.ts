import { describe, expect, it } from 'vitest'
import { CircuitBreaker } from '../src/main/gateway/circuit-breaker.js'

function make(config = { failureThreshold: 5, cooldownMs: 300_000 }) {
  let time = 1_000
  const breaker = new CircuitBreaker(() => config, () => time)
  return { breaker, advance: (ms: number) => { time += ms } }
}

describe('CircuitBreaker (Req 11)', () => {
  it('连续 5 次失败后冷却期内拒绝，且仅影响该供应商', () => {
    const { breaker } = make()
    for (let i = 0; i < 4; i++) breaker.onResult('p', false, 'NetworkError')
    expect(() => breaker.guard('p')).not.toThrow()
    breaker.onResult('p', false, 'ProviderError')
    expect(() => breaker.guard('p')).toThrowError(expect.objectContaining({ kind: 'CircuitOpenError' }))
    expect(() => breaker.guard('other')).not.toThrow()
  })

  it('一次成功清零连续失败计数', () => {
    const { breaker } = make()
    for (let i = 0; i < 4; i++) breaker.onResult('p', false, 'NetworkError')
    breaker.onResult('p', true)
    for (let i = 0; i < 4; i++) breaker.onResult('p', false, 'NetworkError')
    expect(() => breaker.guard('p')).not.toThrow()
  })

  it('冷却到期自动恢复；半开再失败立即重新熔断，成功则清零', () => {
    const { breaker, advance } = make()
    for (let i = 0; i < 5; i++) breaker.onResult('p', false, 'TimeoutError')
    advance(299_999)
    expect(() => breaker.guard('p')).toThrow()
    advance(2)
    expect(() => breaker.guard('p')).not.toThrow()
    breaker.onResult('p', false, 'TimeoutError')
    expect(breaker.isOpen('p')).toBe(true)
    advance(300_001)
    expect(() => breaker.guard('p')).not.toThrow()
    breaker.onResult('p', true)
    for (let i = 0; i < 4; i++) breaker.onResult('p', false, 'TimeoutError')
    expect(breaker.isOpen('p')).toBe(false)
  })

  it('CancelledError 不计入失败', () => {
    const { breaker } = make()
    for (let i = 0; i < 20; i++) breaker.onResult('p', false, 'CancelledError')
    expect(() => breaker.guard('p')).not.toThrow()
  })

  it('阈值读取失败时回退默认 5 次', () => {
    const breaker = new CircuitBreaker(() => { throw new Error('bad') })
    for (let i = 0; i < 5; i++) breaker.onResult('p', false, 'NetworkError')
    expect(breaker.isOpen('p')).toBe(true)
  })
})
