import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerVisualStudioIpc } from '../src/main/ipc-visual-studio.js'
import { AppDatabase } from '../src/main/database.js'
import { VisualStudioService } from '../src/main/services/visual-studio-service.js'
import { VisualStudioQueue } from '../src/main/services/visual-studio-queue.js'
import type { VisualAssetService } from '../src/main/services/visual-asset-service.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import type { PictureBrief, GeneratePictureInput } from '../src/shared/visual-studio.js'
import { pictureSignature, visualJobSummary } from '../src/shared/visual-studio.js'
import { GatewayError } from '../src/main/gateway/types.js'

const handlers = vi.hoisted(() => new Map<string, (event: unknown, payload: unknown) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, handler: (event: unknown, payload: unknown) => unknown) => handlers.set(name, handler) } }))

const dbs: AppDatabase[]=[]
afterEach(()=>{dbs.splice(0).forEach(db=>db.close())})
function setup() {
  const db=new AppDatabase(':memory:');dbs.push(db)
  const article=db.saveArticle({materialIds:[],manualOutline:'',status:'draft',source:'manual',rawMarkdown:'# 标题\n\n第一段\n\n第二段'})
  const pack=db.saveVisualPack({articleId:article.id,articleVersionId:article.currentVersionId,articleStatusSnapshot:'draft',cover:{visual:'',prompt:'',overlayText:''},inlineImages:[],releaseImages:[],rawXml:'<visual-studio/>'})
  const pictures: PictureBrief[]=[0,1].map(slot=>({id:crypto.randomUUID(),kind:'inline',slot,subject:`主题${slot}`,purpose:'解释',ratio:'16:9',alt:'说明',caption:'',anchor:{block:slot?'第二段':'第一段',occurrence:0,placement:'after'},priority:'required',prompt:`提示词${slot}`,promptLocked:false,promptStale:false}))
  const plan=db.visualStudio.create({id:pack.id,articleId:article.id,articleVersionId:article.currentVersionId,sourceMarkdown:article.rawMarkdown,revision:1,nextSlot:2,title:'标题',reasoning:'正文图',pictures,promptsStale:false,createdAt:new Date().toISOString()})
  const saveAsset=(input:{packId:string;slot?:number;kind:'inline'|'cover'|'release';prompt:string})=>db.saveVisualAsset({...input,slot:input.slot??0,fileName:`${crypto.randomUUID()}.png`,source:'generated',providerId:'p',model:'m'})
  const generate=vi.fn(async (input)=>saveAsset(input))
  const resumePendingTasks=vi.fn(async()=>0)
  const assets={generate,edit:generate,resumePendingTasks} as unknown as VisualAssetService
  const chat=vi.fn(async()=>({content:JSON.stringify({pictures:[]})}))
  const service=new VisualStudioService(db,{chat} as unknown as ModelGateway,assets,'.')
  const queue=new VisualStudioQueue(db,service,assets)
  const input=(picture=plan.pictures[0],p=plan):GeneratePictureInput=>({planId:p.id,pictureId:picture.id,expectedRevision:p.revision,providerId:'p',model:'m',referenceMode:'text'})
  return {db,plan,article,service,queue,assets,generate,resumePendingTasks,saveAsset,input,chat}
}

describe('配图可靠性和增量更新',()=>{
  it('修改一张图片只让该图提示词失效，其他图片仍可生成',async()=>{
    const s=setup()
    const next=s.service.savePlan({...s.plan,pictures:s.plan.pictures.map((p,i)=>i? p:{...p,subject:'新主题'})})
    expect(next.pictures.map(p=>p.promptStale)).toEqual([true,false])
    await expect(s.service.generate(s.input(next.pictures[0],next))).rejects.toThrow('本图')
    await expect(s.service.generate(s.input(next.pictures[1],next))).resolves.toHaveProperty('id')
  })
  it('旧候选图必须更新或明确确认沿用；再次修改后旧确认失效',async()=>{
    const s=setup(),p=s.plan.pictures[0]
    const asset=await s.service.generate(s.input())
    let next=s.service.savePlan({...s.plan,pictures:s.plan.pictures.map(i=>i.id===p.id?{...i,prompt:'新的人工提示词'}:i)})
    expect(s.service.assetStates(next.id).find(a=>a.assetId===asset.id)?.status).toBe('outdated')
    expect(()=>s.service.select({planId:next.id,pictureId:p.id,assetId:asset.id,expectedRevision:next.revision})).toThrow('旧')
    next=s.service.select({planId:next.id,pictureId:p.id,assetId:asset.id,expectedRevision:next.revision,allowOutdated:true})
    expect(s.service.preview(next.id).conflicts.some(c=>c.includes('更新或确认'))).toBe(false)
    next=s.service.savePlan({...next,pictures:next.pictures.map(i=>i.id===p.id?{...i,prompt:'再次修改提示词'}:i)})
    expect(s.service.preview(next.id).conflicts.some(c=>c.includes('更新或确认'))).toBe(true)
  })
  it('草稿独立于正式方案，比较版本防覆盖，清空后保留单调递增版本',()=>{
    const s=setup(),draft=s.db.visualStudio.saveDraft({...s.plan,pictures:s.plan.pictures.map(p=>({...p,caption:'草稿图注'}))},0)
    expect(s.db.visualStudio.plan(s.plan.id)).toEqual(s.plan)
    expect(()=>s.db.visualStudio.saveDraft(s.plan,0)).toThrow('其他窗口')
    const next=s.service.savePlan(draft.plan!,draft.revision)
    expect(s.db.visualStudio.draft(s.plan.id)?.plan).toBeNull()
    expect(s.db.visualStudio.draft(s.plan.id)?.revision).toBe(2)
    expect(()=>s.db.visualStudio.saveDraft(next,0)).toThrow('其他窗口')
    expect(s.db.visualStudio.saveDraft(next,2).revision).toBe(3)
  })
  it('读取旧草稿时保留差异，拒绝覆盖新的正式方案',()=>{
    const s=setup(),draft=s.db.visualStudio.saveDraft(s.plan,0)
    s.service.savePlan({...s.plan,pictures:s.plan.pictures.map(p=>({...p,caption:'另一个窗口'}))})
    expect(()=>s.service.savePlan(draft.plan!,draft.revision)).toThrow('更新')
    expect(s.db.visualStudio.draft(s.plan.id)?.plan).toEqual(s.plan)
  })
  it('持久队列可由新实例恢复，重复点击不会重复提交',async()=>{
    const s=setup()
    const first=s.queue.enqueue(s.input()),same=s.queue.enqueue(s.input())
    s.queue.enqueue(s.input(s.plan.pictures[1]))
    expect(same.id).toBe(first.id);expect(s.generate).not.toHaveBeenCalled()
    const restored=new VisualStudioQueue(s.db,s.service,s.assets)
    await restored.initialize()
    await vi.waitFor(()=>expect(s.db.visualStudio.jobs().every(j=>j.status==='completed')).toBe(true))
    expect(s.generate).toHaveBeenCalledTimes(2)
    expect(s.db.listGenerationTasks().filter(j=>j.status==='succeeded')).toHaveLength(2)
  })
  it('续查已有远端任务只取回结果，不发起新的生图',async()=>{
    const s=setup(),job=s.queue.enqueue(s.input())
    s.db.createImageTask({id:'remote-1',providerId:'p',model:'m',packId:s.plan.id,kind:'inline',slot:0,prompt:'提示词'})
    s.db.visualStudio.saveJob({...job,status:'running',remoteTaskId:'remote-1'})
    s.resumePendingTasks.mockImplementationOnce(async()=>{const asset=s.saveAsset({packId:s.plan.id,kind:'inline',slot:0,prompt:'提示词'});s.db.completeImageTask('remote-1',asset.id);return 1})
    await s.queue.initialize()
    expect(s.db.visualStudio.job(job.id).status).toBe('completed')
    expect(s.generate).not.toHaveBeenCalled()
    expect(s.service.assetStates(s.plan.id)[0].status).toBe('current')
  })
  it('供应商已完成但本地资产缺失时转为待核对，不会永远停在恢复中',async()=>{
    const s=setup(),job=s.queue.enqueue(s.input())
    s.db.createImageTask({id:'remote-missing-asset',providerId:'p',model:'m',packId:s.plan.id,kind:'inline',slot:0,prompt:'提示词'})
    s.db.completeImageTask('remote-missing-asset','missing-asset')
    s.db.visualStudio.saveJob({...job,status:'running',remoteTaskId:'remote-missing-asset'})
    await s.queue.initialize()
    expect(s.db.visualStudio.job(job.id)).toMatchObject({status:'unknown',error:expect.stringContaining('本地图片尚未恢复')})
    expect(s.generate).not.toHaveBeenCalled()
  })
  it('续查暂时不可用时允许再次查询原任务，不自动重新生图',async()=>{
    const s=setup(),job=s.queue.enqueue(s.input())
    s.db.createImageTask({id:'remote-pending',providerId:'p',model:'m',packId:s.plan.id,kind:'inline',slot:0,prompt:'提示词'})
    s.db.visualStudio.saveJob({...job,status:'running',remoteTaskId:'remote-pending'})
    await s.queue.initialize()
    expect(s.db.visualStudio.job(job.id)).toMatchObject({status:'unknown',error:expect.stringContaining('再查一次')})
    expect(s.db.getImageTask('remote-pending')?.status).toBe('pending')
    s.resumePendingTasks.mockImplementationOnce(async()=>{const asset=s.saveAsset({packId:s.plan.id,kind:'inline',slot:0,prompt:'提示词'});s.db.completeImageTask('remote-pending',asset.id);return 1})
    await s.queue.control(job.id,'check-result')
    expect(s.db.visualStudio.job(job.id).status).toBe('completed')
    expect(s.generate).not.toHaveBeenCalled()
  })
  it('提交结果不明时不会自动重发，人工确认之后才允许重新提交',async()=>{
    const s=setup(),job=s.queue.enqueue(s.input())
    s.db.visualStudio.saveJob({...job,status:'running'})
    await s.queue.initialize()
    expect(s.db.visualStudio.job(job.id).status).toBe('unknown');expect(s.generate).not.toHaveBeenCalled()
    await expect(s.queue.control(job.id,'retry')).rejects.toThrow('核对')
    await s.queue.control(job.id,'confirm-not-submitted')
    await vi.waitFor(()=>expect(s.db.visualStudio.job(job.id).status).toBe('completed'))
    expect(s.generate).toHaveBeenCalledOnce()
  })
  it('网络错误没有任务标识也视为结果未知，队列不自动增加费用',async()=>{
    const s=setup()
    s.generate.mockRejectedValueOnce(new GatewayError('NetworkError','返回丢失'))
    const job=s.queue.enqueue(s.input());await s.queue.initialize()
    await vi.waitFor(()=>expect(s.db.visualStudio.job(job.id).status).toBe('unknown'))
    expect(s.generate).toHaveBeenCalledOnce()
  })
  it('无图片的异常回包是待核对，不将新点击变成第二次提交',async()=>{
    const s=setup()
    const error=new GatewayError('ParseError','供应商结果待核对')
    error.imageResultPending=true
    s.generate.mockRejectedValueOnce(error)
    const job=s.queue.enqueue(s.input());await s.queue.initialize()
    await vi.waitFor(()=>expect(s.db.visualStudio.job(job.id).status).toBe('unknown'))
    expect(s.queue.enqueue(s.input()).addedCount).toBe(0)
    await expect(s.queue.control(job.id,'retry')).rejects.toThrow('核对')
    expect(s.generate).toHaveBeenCalledOnce()
  })
  it('排队后修改内容会阻止旧任务生成，图注和位置调整不影响图片签名',async()=>{
    const s=setup(),job=s.queue.enqueue(s.input())
    const p=s.plan.pictures[0]
    expect(pictureSignature(s.plan,p)).toBe(pictureSignature(s.plan,{...p,caption:'新图注',anchor:{block:'第二段',occurrence:0,placement:'before'}}))
    s.service.savePlan({...s.plan,pictures:s.plan.pictures.map(i=>({...i,prompt:'新提示词'}))})
    await s.queue.initialize()
    await vi.waitFor(()=>expect(s.db.visualStudio.job(job.id).status).toBe('failed'))
    expect(s.generate).not.toHaveBeenCalled()
  })
  it('质量参数进入持久队列与生成调用',async()=>{
    const s=setup(),job=s.queue.enqueue({...s.input(),quality:'high',resolution:'2k'})
    await s.queue.initialize();await vi.waitFor(()=>expect(s.db.visualStudio.job(job.id).status).toBe('completed'))
    expect(s.generate).toHaveBeenCalledWith(expect.objectContaining({quality:'high',resolution:'2k'}),expect.any(AbortSignal),expect.any(Function))
  })
  it('结果未知仍可按原任务标识再次查询，不重新生图',async()=>{
    const s=setup(),job=s.queue.enqueue(s.input())
    s.db.createImageTask({id:'remote-check',providerId:'p',model:'m',packId:s.plan.id,kind:'inline',slot:0,prompt:'提示词'})
    s.db.failImageTask('remote-check','网络中断')
    s.db.visualStudio.saveJob({...job,status:'unknown',remoteTaskId:'remote-check'})
    s.resumePendingTasks.mockImplementationOnce(async()=>{expect(s.db.getImageTask('remote-check')?.status).toBe('pending');const asset=s.saveAsset({packId:s.plan.id,kind:'inline',slot:0,prompt:'提示词'});s.db.completeImageTask('remote-check',asset.id);return 1})
    await s.queue.control(job.id,'check-result')
    expect(s.db.visualStudio.job(job.id).status).toBe('completed')
    expect(s.generate).not.toHaveBeenCalled()
  })
})

describe('多候选队列（PRD §4.2「数量」）', () => {
  it('count=3 串行入队 3 个同参数任务，依次产出 3 张候选', async () => {
    const s = setup()
    // drain 只在 initialize（含恢复续查）完成后启动；生产环境注册时即调用
    await s.queue.initialize()
    const first = s.queue.enqueue({ ...s.input(), count: 3 })
    const jobs = s.db.visualStudio.jobs(s.plan.id).filter(j => j.pictureId === s.plan.pictures[0]!.id)
    expect(jobs).toHaveLength(3)
    expect(new Set(jobs.map(job => job.id)).size).toBe(3)
    expect(jobs.map(job => job.signature).every(sig => sig === jobs[0]!.signature)).toBe(true)
    // 队列排空后三张候选都落库（串行 FIFO 产出）
    await vi.waitFor(() => {
      const drained = s.db.visualStudio.jobs(s.plan.id).filter(j => j.pictureId === s.plan.pictures[0]!.id)
      expect(drained.every(job => job.status === 'completed' || job.status === 'failed')).toBe(true)
    }, { timeout: 10_000, interval: 50 })
    const produced = s.db.listVisualAssets(s.plan.id).filter(a => a.slot === s.plan.pictures[0]!.slot)
    expect(produced).toHaveLength(3)
    expect(first.addedCount).toBe(3)
  })

  it('重复点击（同参数）幂等返回首个活跃任务，不叠加任务', async () => {
    const s = setup()
    vi.useFakeTimers()
    try {
      const a = s.queue.enqueue(s.input())
      const b = s.queue.enqueue(s.input())
      expect(b.id).toBe(a.id)
      expect(s.db.visualStudio.jobs(s.plan.id)).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })
})


describe('候选数量、计费边界和结果统计', () => {
  it.each([1, 2, 3, 4])('从真实 IPC 入口传入 %i 张，每个请求只产一张，不丢数也不平方', async count => {
    const s = setup(), batchId = crypto.randomUUID()
    registerVisualStudioIpc(s.db, s.assets, s.service, s.queue)
    const enqueue = handlers.get('visual-studio:enqueue')!
    const input = { ...s.input(), count, batchId }
    const first = enqueue(null, input)
    expect(first).toMatchObject({ addedCount: count, batchId, input: { count } })
    expect(enqueue(null, input)).toMatchObject({ addedCount: 0 })
    expect(() => enqueue(null, { ...input, count: count === 1 ? 2 : 1 })).toThrow('不同候选张数')
    await vi.waitFor(() => expect(s.db.visualStudio.jobs().filter(j => j.status === 'completed')).toHaveLength(count))
    expect(s.generate).toHaveBeenCalledTimes(count)
    expect(s.generate.mock.calls.every(([request]) => request.count === 1)).toBe(true)
    expect(s.db.listVisualAssets(s.plan.id)).toHaveLength(count)
  })
  it('IPC 对 0、越界、小数、字符串或空值拒绝入队，省略数量仍只发一次', async () => {
    const s = setup()
    registerVisualStudioIpc(s.db, s.assets, s.service, s.queue)
    const enqueue = handlers.get('visual-studio:enqueue')!
    for (const count of [0, 5, 1.5, '3', null]) {
      expect(() => enqueue(null, { ...s.input(), count })).toThrow('输入校验失败')
    }
    expect(s.db.visualStudio.jobs()).toHaveLength(0)
    expect(enqueue(null, s.input())).toMatchObject({ addedCount: 1 })
    await vi.waitFor(() => expect(s.db.visualStudio.jobs()[0].status).toBe('completed'))
    expect(s.generate).toHaveBeenCalledTimes(1)
  })
  it('单图位写入中途失败整组回滚，防止报错后后台仍生成', () => {
    const s = setup(), original = s.db.beginGenerationTask.bind(s.db)
    vi.spyOn(s.db, 'beginGenerationTask').mockImplementationOnce(original).mockImplementationOnce(() => { throw new Error('磁盘写入失败') })
    expect(() => s.queue.enqueue({ ...s.input(), count: 4 })).toThrow('磁盘写入失败')
    expect(s.db.visualStudio.jobs()).toHaveLength(0)
    expect(s.db.listGenerationTasks()).toHaveLength(0)
  })
  it('四张候选中失败、取消各一，人工重试仅补一张；不能把未核对的远端任务标成取消', async () => {
    const s = setup()
    s.generate.mockRejectedValueOnce(new Error('供应商明确拒绝'))
    s.queue.enqueue({ ...s.input(), count: 4 })
    const jobs = s.db.visualStudio.jobs()
    await s.queue.control(jobs[3].id, 'cancel')
    await s.queue.initialize()
    await vi.waitFor(() => expect(visualJobSummary(s.db.visualStudio.jobs())).toBe('2/4 已完成 · 失败 1 · 已取消 1'))
    expect(s.generate).toHaveBeenCalledTimes(3)
    await s.queue.control(jobs[0].id, 'retry')
    await vi.waitFor(() => expect(visualJobSummary(s.db.visualStudio.jobs())).toBe('3/4 已完成 · 已取消 1'))
    expect(s.generate).toHaveBeenCalledTimes(4)
    s.db.visualStudio.saveJob({ ...jobs[3], status: 'paused', remoteTaskId: 'remote-id' })
    await expect(s.queue.control(jobs[3].id, 'cancel')).rejects.toThrow('尚未提交')
    expect(visualJobSummary(s.db.visualStudio.jobs())).toBe('3/4 已完成 · 已暂停 1')
  })
})
