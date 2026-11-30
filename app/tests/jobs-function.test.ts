import { describe, expect, it } from 'vitest'
import { handler } from '../functions/handler'
import { jobSnapshot } from '../functions/jobs'
import { stableJobId } from '../src/core/jobSource'

function get(path: string, method = 'GET') {
  return handler(new Request(`https://offerpilot.example/functions/v1/app${path}`, { method }))
}

describe('岗位检索 Functions（虚构夹具）', () => {
  it('状态接口明确示例数据边界与总数', async () => {
    const response = await get('/api/jobs/status')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      available: true, service: 'jobhunter', kind: 'examples', total: 6,
      publishedThrough: jobSnapshot.publishedThrough,
    })
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
  it('按关键词、来源、地区和类型筛选，稳定ID及中文标签保持一致', async () => {
    const response = await get('/api/jobs/search?keyword=Agent&source=sample&location=江苏&jobType=graduate&page=1&perPage=20')
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.total).toBe(1)
    const item = body.items[0]
    expect(item).toMatchObject({ source: 'sample', region: '江苏', jobType: 'graduate', jobTypeLabel: '校招', isDemo: true, verified: false })
    expect(item.stableId).toBe(stableJobId(item.source, item.externalId, item.sourceUrl))
  })
  it('区分含JD与缺JD的示例，不编造缺失正文', async () => {
    const a = await (await get('/api/jobs/search?keyword=Agent')).json()
    expect(a.items[0].jdOriginal).toContain('虚构职责')
    const b = await (await get('/api/jobs/search?keyword=商业分析')).json()
    expect(b.items[0].jdOriginal).toBe('')
    expect(b.items[0].sourceUrl).toMatch(/^https:\/\/example\.invalid\//)
  })
  it('地区筛选同时匹配职位标题并保留原地区', async () => {
    const body = await (await get('/api/jobs/search?location=南京')).json()
    expect(body.total).toBe(1)
    expect(body.items[0].title).toContain('南京')
    expect(body.items[0].region).toBe('江苏')
  })
  it('支持多地区和有界分页', async () => {
    const body = await (await get('/api/jobs/search?location=江苏,浙江&page=0&perPage=999')).json()
    expect(body.page).toBe(1)
    expect(body.perPage).toBe(50)
    expect(body.total).toBe(2)
    expect(body.items.every((item: {region: string}) => /江苏|浙江/.test(item.region))).toBe(true)
  })
  it('拒绝非法方法、路径、来源与岗位类型', async () => {
    expect((await get('/api/jobs/search', 'POST')).status).toBe(405)
    expect((await get('/api/jobs/crawl')).status).toBe(404)
    expect((await get('/api/jobs/search?source=unknown')).status).toBe(400)
    expect((await get('/api/jobs/search?jobType=unknown')).status).toBe(400)
  })
  it('只携带明确虚构、去重的示例，不返回真实快照', async () => {
    expect(jobSnapshot.jobs).toHaveLength(6)
    expect(jobSnapshot.jobs.every(job => job.source === 'sample' && job.company.includes('虚构'))).toBe(true)
    expect(new Set(jobSnapshot.jobs.map(job => job.id)).size).toBe(6)
    const body = await (await get('/api/jobs/search?source=ncss')).json()
    expect(body.total).toBe(0)
  })
  it('所有示例来源为保留域名，含JD与缺JD的场景都保留', () => {
    expect(jobSnapshot.jobs.every(job => job.sourceUrl.startsWith('https://example.invalid/'))).toBe(true)
    expect(jobSnapshot.jobs.some(job => job.jdOriginal.length > 0)).toBe(true)
    expect(jobSnapshot.jobs.some(job => job.jdOriginal.length === 0)).toBe(true)
  })
})
