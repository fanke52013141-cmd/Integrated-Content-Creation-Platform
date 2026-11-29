import { afterEach, describe, expect, it } from 'vitest'
import {
  acquireGeneration, activeGenerationDomains, beginGeneration, cancelAllGenerations, cancelGeneration,
  cancelGenerationTask, endGeneration, GenerationConflictError, generationSlotUsage, hasActiveGenerations,
  setGenerationSlotLimits, DEFAULT_GENERATION_SLOT_LIMITS
} from '../src/main/services/generation-registry.js'
import { isCancelledError } from '../src/main/gateway/types.js'

async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let done = false
  promise.then(() => { done = true }, () => { done = true })
  await new Promise((resolve) => setTimeout(resolve, 0))
  return done
}

afterEach(() => {
  cancelAllGenerations()
  setGenerationSlotLimits(() => DEFAULT_GENERATION_SLOT_LIMITS)
})

describe('Generation_Registry lock keys (Req 7.2-7.4, 7.7)', () => {
  it('rejects a second task on the same lock key', async () => {
    await acquireGeneration({ domain: 'articles', lockKey: 'article:a' })
    await expect(acquireGeneration({ domain: 'articles', lockKey: 'article:a' })).rejects.toBeInstanceOf(GenerationConflictError)
  })

  it('runs tasks for different articles in parallel', async () => {
    const a = acquireGeneration({ domain: 'articles', lockKey: 'article:a' })
    const b = acquireGeneration({ domain: 'articles', lockKey: 'article:b' })
    expect(await isSettled(a)).toBe(true)
    expect(await isSettled(b)).toBe(true)
  })

  it('releasing one lease only frees its own lock', async () => {
    const a = await acquireGeneration({ domain: 'articles', lockKey: 'article:a' })
    await acquireGeneration({ domain: 'articles', lockKey: 'article:b' })
    a.release()
    await expect(acquireGeneration({ domain: 'articles', lockKey: 'article:b' })).rejects.toBeInstanceOf(GenerationConflictError)
    await expect(acquireGeneration({ domain: 'articles', lockKey: 'article:a' })).resolves.toBeTruthy()
  })
})

describe('Generation_Registry slot pools (Req 7.5, 7.6)', () => {
  it('queues instead of failing when the text pool is full, then admits in order', async () => {
    setGenerationSlotLimits(() => ({ text: 1, image: 2 }))
    const first = await acquireGeneration({ domain: 'articles', lockKey: 'article:a' })
    const second = acquireGeneration({ domain: 'articles', lockKey: 'article:b' })
    expect(await isSettled(second)).toBe(false)
    expect(generationSlotUsage().text).toMatchObject({ running: 1, waiting: 1, limit: 1 })
    first.release()
    expect(await isSettled(second)).toBe(true)
  })

  it('keeps text and image pools independent', async () => {
    setGenerationSlotLimits(() => ({ text: 1, image: 1 }))
    await acquireGeneration({ domain: 'articles', lockKey: 'article:a' })
    const image = acquireGeneration({ domain: 'visuals', lockKey: 'image:1', category: 'image' })
    expect(await isSettled(image)).toBe(true)
  })

  it('a double release does not free an extra slot', async () => {
    setGenerationSlotLimits(() => ({ text: 2, image: 2 }))
    const a = await acquireGeneration({ domain: 'articles', lockKey: 'article:a' })
    await acquireGeneration({ domain: 'articles', lockKey: 'article:b' })
    a.release()
    a.release()
    await acquireGeneration({ domain: 'articles', lockKey: 'article:c' })
    const d = acquireGeneration({ domain: 'articles', lockKey: 'article:d' })
    expect(await isSettled(d)).toBe(false)
  })

  it('falls back to defaults when the limit provider is invalid', async () => {
    setGenerationSlotLimits(() => { throw new Error('broken settings') })
    expect(generationSlotUsage().text.limit).toBe(DEFAULT_GENERATION_SLOT_LIMITS.text)
    setGenerationSlotLimits(() => ({ text: 0, image: Number.NaN }))
    expect(generationSlotUsage().text.limit).toBe(DEFAULT_GENERATION_SLOT_LIMITS.text)
    expect(generationSlotUsage().image.limit).toBe(DEFAULT_GENERATION_SLOT_LIMITS.image)
  })
})

describe('Generation_Registry cancellation', () => {
  it('cancelling a queued task rejects it with CancelledError and frees its lock key', async () => {
    setGenerationSlotLimits(() => ({ text: 1, image: 2 }))
    await acquireGeneration({ domain: 'articles', lockKey: 'article:a' })
    const queued = acquireGeneration({ domain: 'articles', lockKey: 'article:b', taskId: 'task-b' })
    const outcome = queued.then(() => 'granted', (error: unknown) => error)
    expect(cancelGenerationTask('task-b')).toBe(true)
    expect(isCancelledError(await outcome)).toBe(true)
    expect(generationSlotUsage().text.waiting).toBe(0)
    const again = acquireGeneration({ domain: 'articles', lockKey: 'article:b' })
    expect(await isSettled(again)).toBe(false)
  })

  it('cancelGeneration aborts every running task of a domain', async () => {
    const lease = await acquireGeneration({ domain: 'articles', lockKey: 'article:a' })
    expect(activeGenerationDomains()).toContain('articles')
    expect(hasActiveGenerations()).toBe(true)
    expect(cancelGeneration('articles')).toBe(true)
    expect(lease.signal.aborted).toBe(true)
  })

  it('a stale lease released after cancelAllGenerations does not corrupt the new counter', async () => {
    setGenerationSlotLimits(() => ({ text: 1, image: 2 }))
    const stale = await acquireGeneration({ domain: 'articles', lockKey: 'article:a' })
    cancelAllGenerations()
    expect(hasActiveGenerations()).toBe(false)
    await acquireGeneration({ domain: 'articles', lockKey: 'article:b' })
    stale.release()
    const next = acquireGeneration({ domain: 'articles', lockKey: 'article:c' })
    expect(await isSettled(next)).toBe(false)
  })
})

describe('Generation_Registry legacy API (Req 7.1, 7.9)', () => {
  it('beginGeneration keeps domain-level mutual exclusion', () => {
    const controller = beginGeneration('articles')
    expect(controller.signal.aborted).toBe(false)
    expect(() => beginGeneration('articles')).toThrow(GenerationConflictError)
    endGeneration('articles')
    expect(() => beginGeneration('articles')).not.toThrow()
  })

  it('a task without an explicit lock key conflicts with the legacy domain lock', async () => {
    beginGeneration('layouts')
    await expect(acquireGeneration({ domain: 'layouts' })).rejects.toBeInstanceOf(GenerationConflictError)
  })

  it('cancelAllGenerations aborts legacy and new tasks', async () => {
    const legacy = beginGeneration('topics')
    const lease = await acquireGeneration({ domain: 'articles', lockKey: 'article:z' })
    cancelAllGenerations()
    expect(legacy.signal.aborted).toBe(true)
    expect(lease.signal.aborted).toBe(true)
    expect(activeGenerationDomains()).toEqual([])
  })
})