import { describe, expect, it } from 'vitest'
import { layoutIdentityLabel, publishLayoutParams, resolvePublishLayout } from '../src/shared/publish-layout.js'

const selected = { id: 'old-blue', platform: 'wechat', articleId: 'a', articleVersionId: 'v1', themeId: 'blue' } as const
const newer = { ...selected, id: 'new-green', themeId: 'green' }
const otherArticle = { ...selected, id: 'other', articleId: 'b' }
const web = { ...selected, id: 'web', platform: 'web' } as const
const layouts = [web, otherArticle, newer, selected]
const target = publishLayoutParams(selected)

describe('发布交接只认选中的排版快照', () => {
  it('同一正文版本多份排版，严格按排版稿 ID 而不是首份匹配', () => {
    expect(target).toEqual({ articleId: 'a', articleVersionId: 'v1', layoutId: 'old-blue' })
    expect(resolvePublishLayout(layouts, target)).toEqual({ layout: selected })
    expect(resolvePublishLayout(layouts, { layoutId: selected.id })).toEqual({ layout: selected })
    expect(resolvePublishLayout(layouts.slice(0, -1), target)).toEqual({ error: expect.stringContaining('已删除') })
  })
  it.each([
    [{ ...target, layoutId: '' }, '不存在'],
    [{ articleId: 'a', articleVersionId: 'v1' }, '不存在'],
    [{ ...target, layoutId: 'web' }, '不是公众号稿'],
    [{ ...target, layoutId: 'other' }, '不属于当前文章'],
    [{ ...target, articleVersionId: 'v2' }, '正文版本不符']
  ] as const)('指定目标失效时不回退：%o', (request, reason) => {
    expect(resolvePublishLayout(layouts, request)).toEqual({ error: expect.stringContaining(reason) })
  })
  it('兼容只指定文章和未指定文章的历史入口，不串文或混入网页稿', () => {
    expect(resolvePublishLayout(layouts, { articleId: 'a' }).layout).toBe(newer)
    expect(resolvePublishLayout(layouts, { articleId: 'missing' }).layout).toBeUndefined()
    expect(resolvePublishLayout(layouts, {}).layout).toBe(otherArticle)
  })
  it('同主题同时间的稿件仍有不同标识，旧稿也可辨认', () => {
    const themes = [{ id: 'blue', name: '科技蓝' }]
    expect(layoutIdentityLabel(selected, themes)).toBe('科技蓝 · #OLD-BLUE')
    expect(layoutIdentityLabel({ ...selected, id: 'new-blue' }, themes)).not.toBe(layoutIdentityLabel(selected, themes))
    expect(layoutIdentityLabel({ id: 'legacy' }, themes)).toContain('默认版式')
  })
})
