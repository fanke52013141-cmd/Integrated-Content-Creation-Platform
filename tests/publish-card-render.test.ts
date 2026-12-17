import { describe, expect, it } from 'vitest'
import { parseCardImageDataUrl, renderPublishCardDocument } from '../src/main/services/publish-card-render.js'

const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4/eErAAWaAtFiNrgxAAAAAElFTkSuQmCC'

describe('小红书卡片渲染数据', () => {
  it('接受有效 PNG data URL', () => {
    const image = parseCardImageDataUrl(pixel)
    expect(image?.mimeType).toBe('image/png')
    expect(image?.data.length).toBeGreaterThan(8)
  })

  it('拒绝非 PNG/JPG 或伪造的图片数据', () => {
    expect(() => parseCardImageDataUrl('data:image/gif;base64,AAAA')).toThrow('PNG 或 JPG')
    expect(() => parseCardImageDataUrl('data:image/png;base64,aGVsbG8=')).toThrow('有效的 PNG')
  })

  it('不为每张步骤卡强行标注同一个 01', () => {
    const html = renderPublishCardDocument({ id: 'step-2', type: 'steps', title: '步骤二', text: '正文' })
    expect(html).toContain('步骤二')
    expect(html).not.toContain('>01<')
  })

  it('转义外部文字，并维持固定画布', () => {
    const html = renderPublishCardDocument({
      id: 'page-1',
      type: 'point',
      title: '<script>bad()</script>',
      text: '第一行\n第二行',
      image: pixel
    })
    expect(html).toContain('width:1080px')
    expect(html).toContain('height:1440px')
    expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;')
    expect(html).not.toContain('<script>bad()</script>')
    expect(html).toContain('第一行<br>第二行')
  })
})
