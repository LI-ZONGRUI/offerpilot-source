import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSeed } from '../src/core/seed'
import type { Job } from '../src/core/types'
import { getState, setState } from '../src/core/store'
import { addJob, createApplication, createVersion, importApplication, markSelfReported } from '../src/core/actions'
import { analyzeJobMatch } from '../src/core/jobMatch'
import { auditResume } from '../src/core/resumeAudit'
import {
  findExistingJob,
  isHttpUrl,
  mapJobHunterJob,
  manualJobInput,
  normalizeSourceUrl,
  stableJobId,
  toJobInput,
} from '../src/core/jobSource'
import { buildApplicationPrep, PREP_SCHEMA } from '../src/core/applicationPrep'
import { buildWeakTopicDigest } from '../src/core/assessment'
import { createPracticeSession, type PracticeQuestion, type PracticeSession } from '../src/core/practice'
import { savePracticeSession } from '../src/core/practiceStore'
import { runAgentTool, validateToolCall } from '../src/core/agentTools'
import { planLocally } from '../src/core/agentPlanner'
import { getJobSourceStatus, normalizeQuery, resolveJobHunterBase, searchJobHunter } from '../server/jobSource'

const NOW = new Date('2026-11-26T00:00:00Z')
const NOW_ISO = NOW.toISOString()

function seed() {
  return buildSeed(NOW)
}

function storageStub(): Map<string, string> {
  const map = new Map<string, string>()
  const store = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
    clear: () => { map.clear() },
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size },
  }
  vi.stubGlobal('localStorage', store as unknown as Storage)
  return map
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('09C 岗位来源映射：稳定 ID、去重与样例标记', () => {
  it('同一来源与外部 ID 生成稳定 ID，来源或 ID 变化则不同', () => {
    const a = stableJobId('ncss', '123', 'https://jobs.example.org/post/1')
    const b = stableJobId('ncss', '123', 'https://jobs.example.org/post/2')
    expect(a).toBe(b)
    expect(a.startsWith('J-TH-')).toBe(true)
    expect(stableJobId('shixiseng', '123', 'https://jobs.example.org/post/1')).not.toBe(a)
    expect(stableJobId('ncss', '124', 'https://jobs.example.org/post/1')).not.toBe(a)
  })

  it('映射 JobHunter 字段，缺公司或职位则丢弃，无效链接留空', () => {
    const item = mapJobHunterJob({
      id: 7,
      job_title: ' 数据分析实习生 ',
      company_name: '示例公司',
      location: '香港',
      salary: '200/天',
      job_type: 'intern',
      education: '本科',
      publish_date: '2026-11-20',
      job_desc: '负责数据清洗与看板。',
      job_url: 'https://example.invalid/student/jobs/7.html',
      source: 'ncss',
    }, NOW_ISO)
    expect(item).not.toBeNull()
    expect(item!.title).toBe('数据分析实习生')
    expect(item!.company).toBe('示例公司')
    expect(item!.externalId).toBe('7')
    expect(item!.sourceLabel).toBe('国家大学生就业服务平台')
    expect(item!.verified).toBe(false)
    expect(item!.isDemo).toBe(false)
    expect(item!.fetchedAt).toBe(NOW_ISO)
    expect(item!.sourceUrl).toBe('https://example.invalid/student/jobs/7.html')

    expect(mapJobHunterJob({ company_name: '只有公司' })).toBeNull()
    expect(mapJobHunterJob({ job_title: '只有职位' })).toBeNull()
    expect(mapJobHunterJob('not-an-object')).toBeNull()

    const badUrl = mapJobHunterJob({
      id: 8, job_title: '岗位', company_name: '公司', job_url: 'javascript:alert(1)',
    })
    expect(badUrl!.sourceUrl).toBe('')
    expect(isHttpUrl('javascript:alert(1)')).toBe(false)
  })

  it('来源方样例标记与 example 域名标记为 isDemo；JD 保留原文不补全', () => {
    const byMarker = mapJobHunterJob({
      id: 9, job_title: '样例岗位', company_name: '样例公司', dataType: 'SAMPLE_NOT_FOR_REAL_DELIVERY',
    })
    expect(byMarker!.isDemo).toBe(true)
    const byPlatform = mapJobHunterJob({ id: 10, job_title: '样例', company_name: '样例', platform: 'SAMPLE' })
    expect(byPlatform!.isDemo).toBe(true)
    const byUrl = mapJobHunterJob({
      id: 11, job_title: '样例', company_name: '样例', job_url: 'https://jobs.example.com/post/1',
    })
    expect(byUrl!.isDemo).toBe(true)

    const emptyJd = mapJobHunterJob({ id: 12, job_title: '岗位', company_name: '公司' })
    expect(emptyJd!.jdOriginal).toBe('')
    expect(emptyJd!.region).toBe('')
    expect(emptyJd!.salaryText).toBe('')
  })

  it('重复导入按稳定 ID、规范化 URL、来源+外部 ID 命中', () => {
    const item = mapJobHunterJob({
      id: 30, job_title: '岗位 A', company_name: '公司 A',
      job_url: 'https://jobs.example.org/post/30#fragment', source: 'ncss',
    }, NOW_ISO)!
    const job = { ...toJobInput(item) } as Job
    job.sourceUrl = 'https://jobs.example.org/post/30/#fragment'
    expect(normalizeSourceUrl(job.sourceUrl)).toBe('https://jobs.example.org/post/30')

    expect(findExistingJob([job], { ...item })?.id).toBe(item.stableId)
    expect(findExistingJob([job], {
      stableId: 'J-TH-OTHER', sourceUrl: 'https://jobs.example.org/post/30', externalId: '', source: 'ncss',
    })?.id).toBe(job.id)
    expect(findExistingJob([job], {
      stableId: 'J-TH-OTHER-2', sourceUrl: '', externalId: '30', source: 'ncss',
    })?.id).toBe(job.id)
    expect(findExistingJob([job], {
      stableId: 'J-TH-OTHER-3', sourceUrl: '', externalId: '30', source: 'shixiseng',
    })).toBeUndefined()
  })

  it('手动录入保留空值、标记 manual 与演示身份', () => {
    const input = manualJobInput(
      { company: ' 公司 X ', title: ' 岗位 X ', region: '', jdOriginal: ' JD 原文 ', sourceUrl: 'not-a-url' },
      { isDemo: true, now: NOW_ISO },
    )
    expect(input.company).toBe('公司 X')
    expect(input.source).toBe('manual')
    expect(input.sourceLabel).toBe('手动录入')
    expect(input.sourceUrl).toBe('')
    expect(input.verified).toBe(false)
    expect(input.isDemo).toBe(true)
    expect(input.sourceFetchedAt).toBe(NOW_ISO)
  })
})

describe('09C 服务端 JobHunter 适配器：只读、回环、无采集', () => {
  const env = { JOBHUNTER_BASE_URL: 'http://127.0.0.1:5003' }

  it('默认只允许本机 http 地址，拒绝远程、https、路径、凭据与查询', () => {
    expect(resolveJobHunterBase(undefined, {}).origin).toBe('http://127.0.0.1:5003')
    expect(resolveJobHunterBase('http://localhost:5003', {}).origin).toBe('http://localhost:5003')
    for (const bad of [
      'http://jobhunter.example.com:5003',
      'https://127.0.0.1:5003',
      'http://127.0.0.1:5003/api',
      'http://user:pass@127.0.0.1:5003',
      'http://127.0.0.1:5003/?x=1',
      'not a url',
    ]) {
      expect(() => resolveJobHunterBase(bad, {})).toThrow(/JOBHUNTER|JobHunter/i)
    }
  })

  it('检索参数白名单与分页边界', () => {
    expect(normalizeQuery({})).toEqual({ keyword: '', location: '', source: '', jobType: '', page: 1, perPage: 20 })
    expect(normalizeQuery({ page: '0', perPage: '999', jobType: 'other' }).page).toBe(1)
    expect(normalizeQuery({ page: '0', perPage: '999' }).perPage).toBe(50)
    expect(normalizeQuery({ jobType: 'intern' }).jobType).toBe('intern')
    expect(() => normalizeQuery({ source: 'linkedin' })).toThrow(/不支持的来源/)
    expect(normalizeQuery({ keyword: 'x'.repeat(200) }).keyword).toHaveLength(80)
  })

  it('GET /api/jobs 只读检索并映射结果，不触碰采集端点', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return jsonResponse({
        data: [
          { id: 1, job_title: '岗位一', company_name: '公司一', source: 'ncss', job_desc: 'JD' },
          { id: 2, company_name: '缺职位应丢弃' },
        ],
        total: 2,
        page: 2,
        per_page: 10,
      })
    }) as typeof fetch

    const result = await searchJobHunter(
      { keyword: '数据', location: '香港', source: 'ncss', jobType: 'intern', page: '2', perPage: '10' },
      { env, fetcher },
    )
    expect(result.total).toBe(2)
    expect(result.page).toBe(2)
    expect(result.perPage).toBe(10)
    expect(result.items).toHaveLength(1)
    expect(result.items[0].stableId.startsWith('J-TH-')).toBe(true)
    expect(result.note).toContain('只检索 JobHunter 本机已采集数据')

    expect(calls).toHaveLength(1)
    const u = new URL(calls[0].url)
    expect(u.pathname).toBe('/api/jobs')
    expect(u.searchParams.get('keyword')).toBe('数据')
    expect(u.searchParams.get('location')).toBe('香港')
    expect(u.searchParams.get('source')).toBe('ncss')
    expect(u.searchParams.get('job_type')).toBe('intern')
    expect(u.searchParams.get('page')).toBe('2')
    expect(u.searchParams.get('per_page')).toBe('10')
    expect(calls[0].init?.method).toBe('GET')
    expect(calls[0].init?.redirect).toBe('error')
    expect(calls.map(c => new URL(c.url).pathname)).not.toContain('/api/jobs/crawl')
  })

  it('响应格式错误与连接失败均如实返回不可用，不吞异常为成功', async () => {
    const badShape = (async () => jsonResponse({ data: 'nope' })) as unknown as typeof fetch
    await expect(searchJobHunter({}, { env, fetcher: badShape })).rejects.toThrow(/data 数组/)

    const failing = (async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
    const status = await getJobSourceStatus({ env, fetcher: failing })
    expect(status.available).toBe(false)
    expect(status.note).toContain('JobHunter 本地服务不可用')

    const remote = await getJobSourceStatus({ env: { JOBHUNTER_BASE_URL: 'http://10.0.0.8:5003' }, fetcher: failing })
    expect(remote.available).toBe(false)
    expect(remote.baseUrl).toBe('')
    expect(remote.note).toContain('回环')

    const okStatus = await getJobSourceStatus({
      env,
      fetcher: (async () => jsonResponse({ data: [], total: 12 })) as unknown as typeof fetch,
    })
    expect(okStatus.available).toBe(true)
    expect(okStatus.total).toBe(12)
  })
})

describe('09C 投递准备单：只准备、不提交、不登录', () => {
  it('生成 L1/L2/L3 边界与 v0.2 字段，状态始终未提交', () => {
    const s = seed()
    const r = buildApplicationPrep(s, {
      jobId: 'J1', resumeVersionId: 'V1', applicationId: 'A1', includeDemo: true, now: NOW_ISO,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.prep.schema).toBe(PREP_SCHEMA)
    expect(r.prep.submitted).toBe(false)
    expect(r.prep.officialReceipt).toBe(false)
    expect(r.prep.fields.schema).toBe('offerpilot.application-fields/v0.2')
    expect(r.prep.resumeVersion.id).toBe('V1')
    expect(r.prep.resumeVersion.jobId).toBe('J1')
    expect(r.prep.application?.id).toBe('A1')
    expect(r.prep.application?.submissionState).toBe('SELF_REPORTED')
    expect(r.prep.containsDemoData).toBe(true)
    const levels = r.prep.steps.map(x => x.level)
    expect(levels).toEqual(['L1', 'L2', 'L3'])
    expect(r.prep.steps.find(x => x.level === 'L1')?.available).toBe(false)
    expect(r.prep.steps.find(x => x.level === 'L2')?.available).toBe(true)
    expect(r.prep.steps.find(x => x.level === 'L3')?.available).toBe(false)
    expect(r.prep.constraints.join(' ')).toContain('投递准备不等于已投递')
  })

  it('拒绝母版、跨岗位版本、演示身份不一致与申请不匹配', () => {
    const s = seed()
    const master = buildApplicationPrep(s, { jobId: 'J1', resumeVersionId: 'V0', includeDemo: true })
    expect(master.ok).toBe(false)
    if (!master.ok) expect(master.error).toContain('母版')

    const otherJobVersion = { ...s.versions.find(v => v.id === 'V1')!, id: 'VJ2', jobId: 'J2' }
    const cross = buildApplicationPrep({ ...s, versions: [...s.versions, otherJobVersion] }, {
      jobId: 'J1', resumeVersionId: 'VJ2', includeDemo: true,
    })
    expect(cross.ok).toBe(false)
    if (!cross.ok) expect(cross.error).toContain('不能用于岗位')

    const nonDemoVersion = { ...s.versions.find(v => v.id === 'V1')!, id: 'V-REAL', isDemo: false }
    const mismatch = buildApplicationPrep({ ...s, versions: [...s.versions, nonDemoVersion] }, {
      jobId: 'J1', resumeVersionId: 'V-REAL', includeDemo: true,
    })
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.error).toContain('演示身份')

    const wrongApp = buildApplicationPrep(s, {
      jobId: 'J1', resumeVersionId: 'V1', applicationId: 'A2', includeDemo: true,
    })
    expect(wrongApp.ok).toBe(false)
    if (!wrongApp.ok) expect(wrongApp.error).toContain('不属于岗位')

    const missing = buildApplicationPrep(s, { jobId: 'J404', resumeVersionId: 'V1', includeDemo: true })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('不存在')
  })
})

describe('09C 薄弱知识点：只聚合已有练习复盘', () => {
  function sessionOf(overrides: Partial<PracticeSession> = {}): PracticeSession {
    const s = seed()
    const session = createPracticeSession({
      context: {
        application: s.applications.find(a => a.id === 'A1')!,
        job: s.jobs.find(j => j.id === 'J1')!,
        version: s.versions.find(v => v.id === 'V1')!,
        isDemo: true,
      },
      mode: 'business',
      questions: [{ id: 'q1', text: '介绍项目', focus: '项目', source: 'RULE' }],
      now: NOW_ISO,
    })
    return {
      ...session,
      answers: [{
        questionId: 'q1', text: '回答', submittedAt: NOW_ISO,
        evaluation: { score: 60, checks: [], issues: [], summary: '本地规则', knowledgeGaps: ['STAR 结构完整性'] },
        provider: 'RULE',
      }],
      feedback: { overall: 60, summary: '本地规则', items: [{ questionId: 'q1', score: 60, issues: [] }] },
      knowledgeGaps: ['STAR 结构完整性'],
      review: {
        summary: '本地汇总', knowledgeGaps: ['STAR 结构完整性', '量化结果与指标口径'],
        reviewOrder: ['STAR 结构完整性', '量化结果与指标口径'],
        drills: [
          { gap: 'STAR 结构完整性', question: '按 STAR 重讲一次项目。' },
          { gap: '量化结果与指标口径', question: '补充转化率的分母口径。' },
        ],
        source: 'LOCAL_FROM_FEEDBACK', generatedAt: NOW_ISO,
      },
      completedAt: NOW_ISO,
      ...overrides,
    }
  }

  it('按 demo 空间与申请过滤，合并薄弱点并保留复习建议', () => {
    const s = seed()
    const demoA1 = sessionOf()
    const personal = sessionOf({
      sessionId: 'practice-personal', isDemo: false,
      knowledgeGaps: ['个人空间薄弱点'],
      review: {
        summary: 'x', knowledgeGaps: ['个人空间薄弱点'], reviewOrder: ['个人空间薄弱点'],
        drills: [], source: 'LOCAL_FROM_FEEDBACK', generatedAt: NOW_ISO,
      },
    })
    const digest = buildWeakTopicDigest([demoA1, personal], { jobs: s.jobs, isDemo: true })
    expect(digest.sessionCount).toBe(1)
    expect(digest.answeredCount).toBe(1)
    expect(digest.averageScore).toBe(60)
    expect(digest.topics.map(t => t.gap)).toContain('STAR 结构完整性')
    expect(digest.topics.some(t => t.gap === '个人空间薄弱点')).toBe(false)
    expect(digest.topics.find(t => t.gap === 'STAR 结构完整性')?.drills[0]).toContain('STAR')
    expect(digest.topics.find(t => t.gap === 'STAR 结构完整性')?.jobLabels[0]).toContain('Agent 开发工程师')

    const filtered = buildWeakTopicDigest([demoA1, personal], { jobs: s.jobs, isDemo: true, applicationId: 'A2' })
    expect(filtered.sessionCount).toBe(0)
    expect(filtered.topics).toHaveLength(0)
    expect(filtered.note).toContain('还没有可汇总')
  })
})

describe('09C 演示链路：导入 → 冻结 → 匹配/诊断 → 准备 → 自报/回执 → 测评', () => {
  it('jobId / resumeVersionId / applicationId 全程一致，准备不冒充提交', () => {
    setState(() => buildSeed(NOW))
    const item = mapJobHunterJob({
      id: 'demo-chain-1', job_title: '数据运营（演示）', company_name: '链路演示公司（虚构）',
      location: '香港', job_desc: 'SQL 数据清洗与看板；要求 SQL、Excel。',
      job_url: 'https://example.invalid/student/jobs/demo-chain-1.html', source: 'ncss', platform: 'SAMPLE',
    }, NOW_ISO)!
    expect(item.isDemo).toBe(true)
    const job = addJob(toJobInput(item))
    expect(job.id).toBe(item.stableId)
    expect(job.isDemo).toBe(true)

    const version = createVersion({ name: '链路演示定制版', jobId: job.id, lang: 'zh', factIds: ['F4', 'F1', 'F5'] })
    if ('error' in version) throw new Error(version.error)
    expect(version.jobId).toBe(job.id)

    const match = analyzeJobMatch(job, version)
    expect(match.jobId).toBe(job.id)
    expect(match.resumeVersionId).toBe(version.id)
    const audit = auditResume(version, job)
    expect(audit.resumeVersionId).toBe(version.id)
    expect(audit.jobId).toBe(job.id)

    const prepBefore = buildApplicationPrep(getState(), { jobId: job.id, resumeVersionId: version.id, includeDemo: true })
    expect(prepBefore.ok).toBe(true)
    if (!prepBefore.ok) return
    expect(prepBefore.prep.job.id).toBe(job.id)
    expect(prepBefore.prep.resumeVersion.id).toBe(version.id)
    expect(prepBefore.prep.steps.find(x => x.level === 'L1')?.available).toBe(true)
    expect(prepBefore.prep.steps.find(x => x.level === 'L3')?.available).toBe(false)
    expect(prepBefore.prep.submitted).toBe(false)
    expect(prepBefore.prep.containsDemoData).toBe(true)

    const app = createApplication(job.id, version.id)
    expect(app.submissionState).toBe('NOT_SUBMITTED')
    expect(getState().applications.find(a => a.id === app.id)?.jobId).toBe(job.id)
    expect(getState().applications.find(a => a.id === app.id)?.resumeVersionId).toBe(version.id)

    const prepAfter = buildApplicationPrep(getState(), {
      jobId: job.id, resumeVersionId: version.id, applicationId: app.id, includeDemo: true,
    })
    expect(prepAfter.ok).toBe(true)
    if (!prepAfter.ok) return
    expect(prepAfter.prep.application?.id).toBe(app.id)
    expect(prepAfter.prep.application?.submissionState).toBe('NOT_SUBMITTED')
    expect(prepAfter.prep.submitted).toBe(false)

    markSelfReported(app.id)
    const selfReported = buildApplicationPrep(getState(), {
      jobId: job.id, resumeVersionId: version.id, applicationId: app.id, includeDemo: true,
    })
    expect(selfReported.ok).toBe(true)
    if (!selfReported.ok) return
    expect(selfReported.prep.application?.submissionState).toBe('SELF_REPORTED')
    // 准备单本身始终不是一次提交；真实状态只来自 Application。
    expect(selfReported.prep.submitted).toBe(false)
    expect(selfReported.prep.officialReceipt).toBe(false)

    const receipt = importApplication({
      id: 'DEMO-RECEIPT-1', jobId: job.id, resumeVersionId: version.id,
      submissionState: 'RECEIPT_CONFIRMED', progressStage: 'APPLIED', stageSource: 'IMPORT',
      submittedAt: NOW_ISO, evidenceRef: 'DEMO-RECEIPT-REF', isDemo: true,
    })
    expect(receipt.id).toBe('DEMO-RECEIPT-1')
    expect(receipt.submissionState).toBe('RECEIPT_CONFIRMED')
    expect(receipt.isDemo).toBe(true)

    const session = createPracticeSession({
      context: { application: app, job, version, isDemo: true },
      mode: 'business',
      questions: [{ id: 'q1', text: '讲一次数据清洗经历', focus: '项目', source: 'RULE' }],
      now: NOW_ISO,
    })
    const digest = buildWeakTopicDigest([{
      ...session,
      answers: [{
        questionId: 'q1', text: '回答', submittedAt: NOW_ISO,
        evaluation: { score: 55, checks: [], issues: [], summary: '规则', knowledgeGaps: ['SQL 指标口径'] },
        provider: 'RULE',
      }],
      feedback: { overall: 55, summary: '规则', items: [{ questionId: 'q1', score: 55, issues: [] }] },
      knowledgeGaps: ['SQL 指标口径'],
      review: {
        summary: '本地汇总', knowledgeGaps: ['SQL 指标口径'], reviewOrder: ['SQL 指标口径'],
        drills: [{ gap: 'SQL 指标口径', question: '说明指标分母与时间窗。' }],
        source: 'LOCAL_FROM_FEEDBACK', generatedAt: NOW_ISO,
      },
      completedAt: NOW_ISO,
    }], { jobs: getState().jobs, isDemo: true, applicationId: app.id })
    expect(digest.sessionCount).toBe(1)
    expect(digest.topics[0].gap).toBe('SQL 指标口径')
    expect(digest.topics[0].applicationIds).toEqual([app.id])
    expect(digest.topics[0].jobLabels[0]).toContain('数据运营（演示）')
  })
})

describe('09C Agent：真实能力注册，准备不越权', () => {
  it('本地规划器识别岗位搜索、投递准备与薄弱知识点', () => {
    const s = seed()
    const search = planLocally('帮我搜索岗位 数据分析', s)
    expect(search.intent).toBe('PREPARE_JOB_SEARCH')
    expect(search.steps[0].tool).toBe('search_jobs')
    expect(search.steps[0].args).toEqual({ keyword: '数据分析' })

    const prep = planLocally('准备投递 Agent 开发工程师', s)
    expect(prep.intent).toBe('PREPARE_APPLICATION')
    expect(prep.steps[0].tool).toBe('prepare_application')
    expect(prep.steps[0].args).toEqual({ jobId: 'J1', resumeVersionId: 'V1' })

    const weak = planLocally('看看我的薄弱知识点', s)
    expect(weak.intent).toBe('QUERY_WEAK_TOPICS')
    expect(weak.steps[0].tool).toBe('get_weak_topics')
  })

  it('search_jobs 只生成待确认搜索入口，不写岗位库、不触发采集', () => {
    const s = seed()
    const before = JSON.stringify(s)
    const r = runAgentTool(
      { tool: 'search_jobs', args: { keyword: '数据分析', location: '上海', source: 'ncss' } },
      { state: s, now: NOW.getTime() },
    )
    expect(r.ok).toBe(true)
    expect(r.pending?.kind).toBe('JOB_SEARCH')
    expect(decodeURIComponent(r.pending!.route)).toContain('kw=数据分析')
    expect(decodeURIComponent(r.pending!.route)).toContain('loc=上海')
    expect(r.pending?.detail).toContain('不抓取网页')
    expect(JSON.stringify(s)).toBe(before)
    expect(validateToolCall('search_jobs', { source: 'linkedin' }, s)).toContain('不支持的岗位来源')
  })

  it('prepare_application 复用已有申请，只给准备入口；越权参数被拒绝', () => {
    const s = seed()
    const before = JSON.stringify(s)
    const r = runAgentTool({ tool: 'prepare_application', args: { jobId: 'J1' } }, { state: s, now: NOW.getTime() })
    expect(r.ok).toBe(true)
    expect(r.pending?.kind).toBe('APPLICATION_PREP')
    expect(r.pending?.route).toBe('#/apply/app=A1')
    expect(r.pending?.detail).toContain('不会提交申请')
    expect(JSON.stringify(s)).toBe(before)

    const master = runAgentTool(
      { tool: 'prepare_application', args: { jobId: 'J1', resumeVersionId: 'V0' } },
      { state: s, now: NOW.getTime() },
    )
    expect(master.ok).toBe(false)
    expect(master.summary).toContain('母版')

    const noVersion = runAgentTool({ tool: 'prepare_application', args: { jobId: 'J2' } }, { state: s, now: NOW.getTime() })
    expect(noVersion.ok).toBe(false)
    expect(noVersion.summary).toContain('冻结')
  })

  it('get_weak_topics 读取当前空间练习，不跨空间、不写记录', () => {
    const map = storageStub()
    const s = seed()
    const empty = runAgentTool({ tool: 'get_weak_topics', args: {} }, { state: s, now: NOW.getTime(), storageMode: 'demo' })
    expect(empty.ok).toBe(true)
    expect(empty.summary).toContain('没有可汇总')

    const session = createPracticeSession({
      context: {
        application: s.applications.find(a => a.id === 'A1')!,
        job: s.jobs.find(j => j.id === 'J1')!,
        version: s.versions.find(v => v.id === 'V1')!,
        isDemo: true,
      },
      mode: 'hr',
      questions: [{ id: 'q1', text: '自我介绍', focus: '动机', source: 'RULE' } as PracticeQuestion],
      now: NOW_ISO,
    })
    const saved = savePracticeSession({
      ...session,
      answers: [{
        questionId: 'q1', text: '回答', submittedAt: NOW_ISO,
        evaluation: { score: 70, checks: [], issues: [], summary: '规则', knowledgeGaps: ['个人贡献边界'] },
        provider: 'RULE',
      }],
      feedback: { overall: 70, summary: '规则', items: [{ questionId: 'q1', score: 70, issues: [] }] },
      knowledgeGaps: ['个人贡献边界'],
      completedAt: NOW_ISO,
    })
    expect(saved.ok).toBe(true)
    const beforeStore = map.get('offerpilot.practice.v1')

    const r = runAgentTool({ tool: 'get_weak_topics', args: {} }, { state: s, now: NOW.getTime(), storageMode: 'demo' })
    expect(r.ok).toBe(true)
    expect(r.summary).toContain('1 场')
    expect((r.bullets ?? []).join('\n')).toContain('个人贡献边界')
    expect(map.get('offerpilot.practice.v1')).toBe(beforeStore)

    const otherSpace = runAgentTool(
      { tool: 'get_weak_topics', args: {} },
      { state: s, now: NOW.getTime(), storageMode: 'personal' },
    )
    expect(otherSpace.ok).toBe(true)
    expect(otherSpace.summary).toContain('个人空间没有可汇总')
  })
})
