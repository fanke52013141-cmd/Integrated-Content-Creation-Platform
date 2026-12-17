import { createAccountFields } from '../src/shared/domain.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppDatabase } from '../src/main/database.js'
import { VisualStudioService } from '../src/main/services/visual-studio-service.js'
import { VisualAssetService } from '../src/main/services/visual-asset-service.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import type { PictureBrief, VisualPlan, VisualStyleInput } from '../src/shared/visual-studio.js'
import { articleBlocks } from '../src/shared/visual-studio.js'

const resources: Array<{ db: AppDatabase; dir: string }> = []
afterEach(() => resources.splice(0).forEach(({ db,dir }) => { db.close(); rmSync(dir,{recursive:true,force:true}) }))
function setup() {
  const dir = mkdtempSync(join(tmpdir(),'moliu-visual-studio-')), db = new AppDatabase(join(dir,'test.db'))
  resources.push({db,dir})
  const article = db.saveArticle({materialIds:[],manualOutline:'',status:'draft',source:'manual',rawMarkdown:'# 测试文章\n\n第一段内容\n\n第二段内容'})
  let payload: unknown = {reasoning:'短文无需正文图',pictures:[]}
  const chat = vi.fn(async () => ({content:JSON.stringify(payload),providerId:'p',model:'m',latencyMs:1,extractionMatched:false,jsonModeSimulated:false}))
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6oKAAAAAASUVORK5CYII='
  const gateway = {chat,uploadImage:vi.fn(async()=> 'https://image.example/reference.png'),generateImage:vi.fn(async()=>({base64:png,providerId:'p',model:'m',latencyMs:1})),editImage:vi.fn(async()=>({base64:png,providerId:'p',model:'m',latencyMs:1}))} as unknown as ModelGateway
  const assets = new VisualAssetService(db,gateway,join(dir,'images')), service = new VisualStudioService(db,gateway,assets,join(dir,'images'))
  const plan = async () => service.plan({articleId:article.id,providerId:'p',model:'m',count:'auto',density:'minimal',cover:false,header:false,maxInline:8})
  const styleInput: VisualStyleInput = {name:'纸感',description:'柔和纸张质感',medium:'插画',colors:'暖色',composition:'简洁',avoid:'水印',references:[]}
  function addPicture(plan: VisualPlan, kind: PictureBrief['kind'] = 'inline',slot = plan.nextSlot) {
    return service.savePlan({...plan,pictures:[...plan.pictures,{id:crypto.randomUUID(),kind,slot,subject:'测试主题',purpose:'说明内容',ratio:'16:9',alt:'主题说明',caption:'',anchor:{block:'第一段内容',occurrence:0,placement:'after'},priority:'required',prompt:'一个清晰的画面',promptLocked:false}]})
  }
  const asset = (p:VisualPlan,picture:PictureBrief) => db.saveVisualAsset({packId:p.id,kind:picture.kind==='header'?'inline':picture.kind,slot:picture.slot,prompt:'候选图',fileName:`${crypto.randomUUID()}.png`,source:'imported'})
  return {db,dir,article,service,gateway,chat,plan,styleInput,addPicture,asset,setPayload:(value:unknown)=>{payload=value},png}
}

describe('内容配图工作台',()=>{
  it('自动规划允许零正文图，并严格验证数量、角色和有效位置',async()=>{
    const s=setup(), plan=await s.plan()
    expect(plan.pictures).toHaveLength(0)
    expect(s.db.getArticle(s.article.id)?.currentVersionId).toBe(s.article.currentVersionId)
    s.setPayload({reasoning:'错误位置',pictures:[{kind:'inline',subject:'场景',purpose:'解释',blockIndex:99,ratio:'16:9',alt:'说明',priority:'required'}]})
    await expect(s.plan()).rejects.toThrow('位置无效')
    await expect(s.service.plan({articleId:s.article.id,providerId:'p',model:'m',count:0,density:'standard',cover:false,header:false,maxInline:8})).rejects.toThrow('数量')
  })
  it('数字字符串指向准确段落；缺失或错误位置不退回文章开头', async () => {
    const s = setup()
    const brief = {kind:'inline',subject:'场景',purpose:'解释',ratio:'16:9',alt:'说明',priority:'required'}
    s.setPayload({reasoning:'第三段',pictures:[{...brief,blockIndex:'2'}]})
    expect((await s.plan()).pictures[0].anchor.block).toBe('第二段内容')
    s.setPayload({reasoning:'缺少位置',pictures:[brief]})
    await expect(s.plan()).rejects.toThrow('位置无效')
  })
  it('未勾选图不生成、不拦截应用；没有有效变更时不创建版本', async () => {
    const s = setup()
    let p = s.addPicture(s.addPicture(await s.plan()))
    p = s.service.savePlan({...p,pictures:p.pictures.map((item, index) => ({...item, ...(index === 0 ? {included:false} : {priority:'optional' as const})}))})
    expect(s.service.preview(p.id)).toMatchObject({hasChanges:false, inserted:0, conflicts:[]})
    expect(s.service.apply({planId:p.id, expectedRevision:p.revision, baseVersionId:s.article.currentVersionId}).currentVersionId).toBe(s.article.currentVersionId)
    await expect(s.service.generate({planId:p.id,pictureId:p.pictures[0].id,expectedRevision:p.revision,providerId:'p',model:'m',referenceMode:'text'})).rejects.toThrow('勾选')
    expect(s.gateway.generateImage).not.toHaveBeenCalled()
  })
  it('锁定空提示词不保存；切换风格后的锁定旧提示词不会被悄悄使用', async () => {
    const s = setup(); let p = s.addPicture(await s.plan())
    const tune = (patch: Partial<PictureBrief>) => ({...p, pictures:p.pictures.map(item => ({...item,...patch}))})
    expect(() => s.service.savePlan(tune({prompt:' ',promptLocked:true}))).toThrow('空提示词')
    p = s.service.savePlan(tune({prompt:'纯蓝水彩',promptLocked:true}))
    p = s.service.savePlan({...p, style:s.db.visualStudio.saveStyle({...s.styleInput, medium:'黑白摄影'})})
    const input = {planId:p.id,expectedRevision:p.revision,providerId:'p',model:'m'}
    await expect(s.service.prompts(input)).rejects.toThrow('解锁更新')
    await expect(s.service.generate({...input,pictureId:p.pictures[0].id,referenceMode:'text'})).rejects.toThrow('更新本图提示词')
    expect(s.gateway.generateImage).not.toHaveBeenCalled()
  })
  it('正文更换后不把旧方案送给模型，保留段落也需显式重新定位', async () => {
    const s = setup(); let p = s.addPicture(await s.plan())
    p = s.service.select({planId:p.id,expectedRevision:p.revision,pictureId:p.pictures[0].id,assetId:s.asset(p,p.pictures[0]).id})
    s.db.saveArticle({...s.article,source:'manual',rawMarkdown:'# 全新标题\n\n第一段内容\n\n别的章节'})
    const input = {planId:p.id,expectedRevision:p.revision,providerId:'p',model:'m'}
    await expect(s.service.prompts(input)).rejects.toThrow('最新正文')
    await expect(s.service.generate({...input,pictureId:p.pictures[0].id,referenceMode:'text'})).rejects.toThrow('最新正文')
    expect(s.gateway.generateImage).not.toHaveBeenCalled()
    expect(s.service.preview(p.id).conflicts[0]).toContain('位置需要重新确认')
  })
  it('同一锚点的图片按方案顺序进入正文，重复应用不新增版本', async () => {
    const s = setup(); let p = s.addPicture(s.addPicture(await s.plan()))
    const [first,second] = p.pictures.map(item => s.asset(p,item))
    for (const [index,asset] of [first,second].entries())
      p = s.service.select({planId:p.id,expectedRevision:p.revision,pictureId:p.pictures[index].id,assetId:asset.id})
    const preview = s.service.preview(p.id)
    expect(preview.markdown.indexOf(first.url)).toBeLessThan(preview.markdown.indexOf(second.url))
    const applied = s.service.apply({planId:p.id,expectedRevision:p.revision,baseVersionId:preview.baseVersionId})
    expect(s.service.preview(p.id).hasChanges).toBe(false)
    expect(s.service.apply({planId:p.id,expectedRevision:p.revision,baseVersionId:applied.currentVersionId}).currentVersionId).toBe(applied.currentVersionId)
  })
  it('风格版本不可变，默认绑定使用新版，历史方案保留快照，支持归档和重启',async()=>{
    const s=setup(), account=s.db.saveAccount({status:'draft',source:'manual',fields:createAccountFields({账号名称:'测试账号'}),wizardAnswers:[]})
    s.db.saveArticle({...s.article,accountId:account.id,source:'manual'})
    const first=s.db.atomic(()=>s.db.visualStudio.saveStyle(s.styleInput))
    s.db.visualStudio.bind(account.id,first.id)
    const plan=await s.plan()
    const second=s.db.atomic(()=>s.db.visualStudio.saveStyle({...s.styleInput,id:first.id,expectedVersionId:first.versionId,name:'新版'}))
    expect(s.db.visualStudio.defaultStyle(account.id)?.versionId).toBe(second.versionId)
    expect(s.db.visualStudio.plan(plan.id).style?.versionId).toBe(first.versionId)
    expect(()=>s.db.visualStudio.saveStyle({...s.styleInput,id:first.id,expectedVersionId:first.versionId})).toThrow('新版本')
    s.db.visualStudio.archive(first.id,true)
    expect((await s.plan()).style).toBeUndefined()
    expect(s.db.visualStudio.history(first.id)).toHaveLength(2)
    const reopened=new AppDatabase(join(s.dir,'test.db'))
    try{expect(reopened.visualStudio.plan(plan.id).style?.versionId).toBe(first.versionId);expect(reopened.visualStudio.styles()[0].archived).toBe(true)}finally{reopened.close()}
  })
  it('增删和排序保留稳定标识，过期保存被拒绝，已删除槽位不复用',async()=>{
    const s=setup(), initial=await s.plan(), first=s.addPicture(initial)
    expect(()=>s.addPicture(initial)).toThrow('更新')
    const removed=s.service.savePlan({...first,pictures:[]})
    expect(()=>s.addPicture(removed,'inline',0)).toThrow('新的槽位')
    const second=s.addPicture(removed)
    expect(second.pictures[0].slot).toBeGreaterThan(first.pictures[0].slot)
  })
  it('更新提示词保留锁定项；仅编辑提示词和图注后仍可生成',async()=>{
    const s=setup();let p=s.addPicture(await s.plan())
    p=s.service.savePlan({...p,pictures:p.pictures.map(i=>({...i,promptLocked:true,prompt:'人工锁定的提示词'}))})
    s.setPayload({pictures:[]})
    p=await s.service.prompts({planId:p.id,expectedRevision:p.revision,providerId:'p',model:'m'})
    expect(p.pictures[0].prompt).toBe('人工锁定的提示词')
    p=s.service.savePlan({...p,pictures:p.pictures.map(i=>({...i,prompt:'人工微调',caption:'图注'}))})
    expect(p.promptsStale).toBe(false)
    const result=await s.service.generate({planId:p.id,pictureId:p.pictures[0].id,expectedRevision:p.revision,providerId:'p',model:'m',referenceMode:'text'})
    expect(result.id).toBeTruthy();expect(s.gateway.generateImage).toHaveBeenCalledOnce()
  })
  it('本地风格参考图确实上传并传入图生图接口，文字模式显式跳过参考图',async()=>{
    const s=setup(), reference=await s.service.importReference(Uint8Array.from(Buffer.from(s.png,'base64')).buffer)
    const style=s.db.visualStudio.saveStyle({...s.styleInput,references:[reference]})
    let p=s.addPicture(await s.plan());p=s.service.savePlan({...p,style})
    s.setPayload({pictures:[{id:p.pictures[0].id,prompt:'新提示词'}]})
    p=await s.service.prompts({planId:p.id,expectedRevision:p.revision,providerId:'p',model:'m'})
    await s.service.generate({planId:p.id,pictureId:p.pictures[0].id,expectedRevision:p.revision,providerId:'p',model:'m',referenceMode:'image'})
    expect(s.gateway.uploadImage).toHaveBeenCalledOnce()
    expect(s.gateway.editImage).toHaveBeenCalledWith(expect.objectContaining({imageUrl:'https://image.example/reference.png',prompt:expect.stringContaining('纸感')}))
    await s.service.generate({planId:p.id,pictureId:p.pictures[0].id,expectedRevision:p.revision,providerId:'p',model:'m',referenceMode:'text'})
    expect(s.gateway.generateImage).toHaveBeenCalledOnce()
  })
  it('候选图必须属于图片项；预览不写文章，重复应用不重复插图，撤销恢复正文与封面表单',async()=>{
    const s=setup();let p=s.addPicture(await s.plan());p=s.addPicture(p,'cover',0)
    const inline=p.pictures[0],cover=p.pictures[1], a=s.asset(p,inline), b=s.asset(p,cover)
    expect(()=>s.service.select({planId:p.id,pictureId:inline.id,assetId:b.id,expectedRevision:p.revision})).toThrow('不属于')
    p=s.service.select({planId:p.id,pictureId:inline.id,assetId:a.id,expectedRevision:p.revision})
    p=s.service.select({planId:p.id,pictureId:cover.id,assetId:b.id,expectedRevision:p.revision})
    const preview=s.service.preview(p.id)
    expect(preview.conflicts).toEqual([]);expect(preview.inserted).toBe(1)
    expect(s.db.getArticle(s.article.id)?.rawMarkdown).toBe(s.article.rawMarkdown)
    const applied=s.service.apply({planId:p.id,expectedRevision:p.revision,baseVersionId:preview.baseVersionId})
    expect(s.db.workflow.getForm(s.article.id)?.coverAssetId).toBe(b.id)
    expect(()=>s.service.apply({planId:p.id,expectedRevision:p.revision,baseVersionId:preview.baseVersionId})).toThrow('变化')
    const again=s.service.apply({planId:p.id,expectedRevision:p.revision,baseVersionId:applied.currentVersionId})
    expect(again.currentVersionId).toBe(applied.currentVersionId)
    expect(again.rawMarkdown.match(/moliu-asset/g)).toHaveLength(1)
    const undone=s.service.undo({planId:p.id,expectedVersionId:again.currentVersionId})
    expect(undone.rawMarkdown).toBe(s.article.rawMarkdown);expect(s.db.workflow.getForm(s.article.id)).toBeNull()
  })
  it('配图应用、重复应用、撤销均保留人工发布信息；只更新封面和过期的排版关联', async () => {
    const s = setup()
    let p = s.addPicture(await s.plan(), 'cover', 0)
    const picture = p.pictures[0], cover = s.asset(p, picture)
    p = s.service.select({ planId: p.id, expectedRevision: p.revision, pictureId: picture.id, assetId: cover.id })
    const saved = {
      articleId: s.article.id, layoutId: 'old-layout', coverAssetId: 'old-cover', thumbMediaId: 'old-thumb',
      publishTitle: '周六去考场，别走错这个门', author: '作者', digest: '人工改写摘要', appId: 'wx',
      digestSource: 'manual' as const, digestVersionId: s.article.currentVersionId,
      contentSourceUrl: 'https://example.org/exam', importSource: { tool: '文档', format: 'markdown' as const, importedAt: '2026-12-10' }
    }
    s.db.workflow.saveForm(saved)
    const applied = s.service.apply({ planId: p.id, expectedRevision: p.revision, baseVersionId: s.article.currentVersionId })
    const expected = { ...saved, layoutId: '', coverAssetId: cover.id, thumbMediaId: '' }
    expect(s.db.workflow.getForm(s.article.id)).toEqual(expected)
    const revision = { publishTitle: '第二次编辑的发布标题', digest: '再次修订摘要' }
    s.db.workflow.saveForm({ ...expected, ...revision })
    const again = s.service.apply({ planId: p.id, expectedRevision: p.revision, baseVersionId: applied.currentVersionId })
    expect(s.db.workflow.getForm(s.article.id)).toEqual({ ...expected, ...revision })
    s.service.undo({ planId: p.id, expectedVersionId: again.currentVersionId })
    expect(s.db.workflow.getForm(s.article.id)).toEqual({ ...saved, ...revision })
  })
  it('只插入正文图时不更换已选的封面和上传标识', async () => {
    const s = setup()
    let p = s.addPicture(await s.plan())
    const pic = p.pictures[0]
    p = s.service.select({ planId: p.id, expectedRevision: p.revision, pictureId: pic.id, assetId: s.asset(p, pic).id })
    const saved = {
      articleId: p.articleId, layoutId: 'layout', coverAssetId: 'cover', thumbMediaId: 'uploaded',
      publishTitle: '人工标题', author: '作者', digest: '人工摘要', appId: 'wx', contentSourceUrl: ''
    }
    s.db.workflow.saveForm(saved)
    const applied = s.service.apply({ planId: p.id, expectedRevision: p.revision, baseVersionId: s.article.currentVersionId })
    expect(s.db.workflow.getForm(p.articleId)).toEqual({ ...saved, layoutId: '' })
    s.db.workflow.saveForm({ ...saved, layoutId: '', coverAssetId: 'different-cover', thumbMediaId: '' })
    s.service.undo({ planId: p.id, expectedVersionId: applied.currentVersionId })
    expect(s.db.workflow.getForm(p.articleId)).toEqual({ ...saved, coverAssetId: 'different-cover', thumbMediaId: '' })
  })
  it('文章改变导致锚点失效时阻止应用，用户暂存内容也不会被覆盖',async()=>{
    const s=setup();let p=s.addPicture(await s.plan());const picture=p.pictures[0],a=s.asset(p,picture)
    p=s.service.select({planId:p.id,pictureId:picture.id,assetId:a.id,expectedRevision:p.revision})
    const changed=s.db.saveArticle({...s.article,rawMarkdown:'# 新版本\n\n不同内容',source:'manual'})
    expect(s.service.preview(p.id).conflicts[0]).toContain('位置')
    expect(()=>s.service.apply({planId:p.id,expectedRevision:p.revision,baseVersionId:changed.currentVersionId})).toThrow('位置')
    s.db.workflow.saveDraft({articleId:changed.id,baseVersionId:changed.currentVersionId,content:'未保存的正文'})
    expect(()=>s.service.preview(p.id)).toThrow('暂存')
  })
  it('分段记录重复文本的出现序号',()=>{
    expect(articleBlocks('# 标题\n\n重复\n\n重复').map(b=>b.occurrence)).toEqual([0,0,1])
  })
  it('代码块内的空行不产生可插图段落，文章中的位置偏移准确',()=>{
    const markdown='# 标题\n\n```js\nfirst()\n\nsecond()\n```\n\n正文'
    const blocks=articleBlocks(markdown)
    expect(blocks).toHaveLength(3)
    expect(blocks[1].text).toBe('```js\nfirst()\n\nsecond()\n```')
    for(const block of blocks) expect(markdown.slice(block.start,block.end)).toBe(block.text)
  })
  it('有效规划清除模型内部位置索引，手动提示词编辑和风格样图可保存',async()=>{
    const s=setup()
    s.setPayload({reasoning:'说明正文',pictures:[{kind:'inline',subject:'内容',purpose:'解释',blockIndex:1,ratio:'16:9',alt:'说明',priority:'required'}]})
    const p=await s.plan()
    expect(p.pictures[0]).not.toHaveProperty('blockIndex')
    expect(p.pictures[0].anchor.block).toBe('第一段内容')
    const reference=await s.service.sampleStyle({providerId:'p',model:'m',style:s.styleInput})
    expect(s.db.visualStudio.reference(reference.id)?.fileName).toBe(reference.fileName)
    expect(s.gateway.generateImage).toHaveBeenCalledWith(expect.objectContaining({prompt:expect.stringContaining('书桌')}))
  })
  it('提示词生成期间方案被修改时拒绝覆盖新方案',async()=>{
    const s=setup(),p=s.addPicture(await s.plan())
    let resolve!: (value: unknown) => void
    s.chat.mockImplementationOnce(()=>new Promise(done=>{resolve=done}) as never)
    const pending=s.service.prompts({planId:p.id,expectedRevision:p.revision,providerId:'p',model:'m'})
    const next=s.service.savePlan({...p,pictures:p.pictures.map(i=>({...i,subject:'人工新主题'}))})
    resolve({content:JSON.stringify({pictures:[{id:p.pictures[0].id,prompt:'旧结果'}]})})
    await expect(pending).rejects.toThrow('更新')
    expect(s.db.visualStudio.plan(p.id)).toEqual(next)
  })
  it('参考图接口失败时向用户报告，绝不暗中切换为纯文字生图',async()=>{
    const s=setup(),reference=await s.service.importReference(Uint8Array.from(Buffer.from(s.png,'base64')).buffer)
    const style=s.db.visualStudio.saveStyle({...s.styleInput,references:[reference]})
    let p=s.addPicture(await s.plan());p=s.service.savePlan({...p,style})
    s.setPayload({pictures:[{id:p.pictures[0].id,prompt:'测试画面'}]})
    p=await s.service.prompts({planId:p.id,expectedRevision:p.revision,providerId:'p',model:'m'})
    vi.mocked(s.gateway.uploadImage).mockRejectedValueOnce(new Error('供应商不支持参考图上传'))
    await expect(s.service.generate({planId:p.id,pictureId:p.pictures[0].id,expectedRevision:p.revision,providerId:'p',model:'m',referenceMode:'image'})).rejects.toThrow('不支持')
    expect(s.gateway.generateImage).not.toHaveBeenCalled()
  })
  it('风格样图保存远端任务，重建服务后只续查，不重复生成',async()=>{
    const s=setup()
    vi.mocked(s.gateway.generateImage).mockImplementationOnce(async input=>{input.onTaskCreated?.('sample-remote');throw new Error('返回中断')})
    await expect(s.service.sampleStyle({providerId:'p',model:'m',style:s.styleInput})).rejects.toThrow('中断')
    expect(s.db.visualStudio.samples()[0].remoteTaskId).toBe('sample-remote')
    const resume=vi.fn(async()=>({base64:s.png,taskId:'sample-remote'}))
    Object.assign(s.gateway,{resumeImageTask:resume})
    const restored=new VisualStudioService(s.db,s.gateway,{} as VisualAssetService,join(s.dir,'images'))
    await restored.resumeStyleSamples()
    expect(s.db.visualStudio.samples()[0].status).toBe('completed')
    expect(s.db.visualStudio.samples()[0].reference?.url).toContain('moliu-asset:')
    expect(resume).toHaveBeenCalledOnce();expect(s.gateway.generateImage).toHaveBeenCalledOnce()
  })
  it('找不到原段落时给出相近位置，必须确认后才能应用',async()=>{
    const s=setup();let p=s.addPicture(await s.plan());const picture=p.pictures[0],asset=s.asset(p,picture)
    p=s.service.select({planId:p.id,pictureId:picture.id,assetId:asset.id,expectedRevision:p.revision})
    s.db.saveArticle({...s.article,source:'manual',rawMarkdown:'# 测试文章\n\n第一段内容补充\n\n第二段内容'})
    const preview=s.service.preview(p.id)
    expect(preview.conflicts).toContain('「测试主题」的位置需要重新确认')
    const suggestion=preview.suggestions?.find(i=>i.anchor.block==='第一段内容补充')
    expect(suggestion).toBeTruthy();expect(preview.inserted).toBe(0)
    p=s.service.savePlan({...p,pictures:p.pictures.map(i=>({...i,anchor:suggestion!.anchor}))})
    expect(s.service.preview(p.id).conflicts).toEqual([])
    expect(s.service.preview(p.id).inserted).toBe(1)
  })
})
