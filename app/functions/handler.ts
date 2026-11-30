import { jobSnapshot } from './jobs.ts'
import { createDatabaseAiHandler } from './ai/gateway.ts'

const SOURCES = new Set(['ncss', 'shixiseng', 'websites', 'api', 'sample'])
const SOURCE_LABELS: Record<string, string> = {
  ncss: '国家大学生就业服务平台',
  shixiseng: '实习僧',
  websites: '企业官网',
  api: '平台接口',
  sample: '虚构示例',
}
const JOB_TYPE_LABELS: Record<string, string> = {
  intern: '实习',
  graduate: '校招',
}
const headers = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers })
}

function clamp(value: string | null, max: number): string {
  return (value ?? '').trim().slice(0, max)
}

function pageValue(value: string | null, fallback: number, max: number): number {
  if (!value) return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.min(max, Math.max(1, Math.floor(parsed))) : fallback
}

function normalizeKeyword(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?<=[A-Za-z0-9+#.])\s+(?=[\u3400-\u9fff])/g, '')
    .replace(/(?<=[\u3400-\u9fff])\s+(?=[A-Za-z0-9+#.])/g, '')
    .replace(/(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '')
}

function stableJobId(source: string, externalId: string, sourceUrl: string): string {
  const seed = `${source}|${externalId || sourceUrl}`.trim().toLowerCase()
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `J-TH-${(hash >>> 0).toString(36).toUpperCase()}`
}

function includes(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase())
}

function status() {
  return {
    available: true,
    service: 'jobhunter',
    kind: jobSnapshot.jobs.every(job => job.source === 'sample') ? 'examples' : 'snapshot',
    baseUrl: '',
    total: jobSnapshot.jobs.length,
    snapshotAt: jobSnapshot.generatedAt,
    publishedThrough: jobSnapshot.publishedThrough,
    note: jobSnapshot.note,
    fetchedAt: new Date().toISOString(),
  }
}

function search(params: URLSearchParams) {
  const source = clamp(params.get('source'), 40)
  if (source && !SOURCES.has(source)) {
    return json({ error: `不支持的来源：${source}`, note: '可改用手动导入 JD。' }, 400)
  }
  const jobType = clamp(params.get('jobType'), 20)
  if (jobType && !['intern', 'graduate'].includes(jobType)) {
    return json({ error: '不支持的岗位类型。', note: '可改用手动导入 JD。' }, 400)
  }
  const keyword = normalizeKeyword(clamp(params.get('keyword'), 80))
  const locations = clamp(params.get('location'), 80).split(',').map(value => value.trim()).filter(Boolean)
  const page = pageValue(params.get('page'), 1, 100)
  const perPage = pageValue(params.get('perPage'), 20, 50)
  const matched = jobSnapshot.jobs
    .filter(job => !keyword || includes(job.title, keyword) || includes(job.company, keyword) || includes(job.jdOriginal, keyword))
    .filter(job => !locations.length || locations.some(location => includes(job.location, location) || includes(job.title, location)))
    .filter(job => !source || job.source === source)
    .filter(job => !jobType || job.jobType === jobType)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || Number(b.id) - Number(a.id))
  const offset = (page - 1) * perPage
  const items = matched.slice(offset, offset + perPage).map(job => ({
    stableId: stableJobId(job.source, job.id, job.sourceUrl),
    externalId: job.id,
    source: job.source,
    sourceLabel: SOURCE_LABELS[job.source] ?? job.source,
    company: job.company,
    title: job.title,
    region: job.location,
    salaryText: job.salary,
    jobType: job.jobType,
    jobTypeLabel: JOB_TYPE_LABELS[job.jobType] ?? job.jobType,
    education: job.education,
    publishedAt: job.publishedAt,
    sourceUrl: job.sourceUrl,
    jdOriginal: job.jdOriginal,
    fetchedAt: jobSnapshot.generatedAt,
    isDemo: job.source === 'sample',
    verified: false as const,
  }))
  return json({
    items,
    total: matched.length,
    page,
    perPage,
    fetchedAt: jobSnapshot.generatedAt,
    note: jobSnapshot.note,
  })
}

export async function handler(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname
  if (path.includes('/api/ai/')) {
    try {
      return await createDatabaseAiHandler(request)
    } catch {
      return json({ error: '智能服务暂不可用，基础求职功能不受影响。', code: 'ai_unavailable' }, 503)
    }
  }
  if (request.method !== 'GET') {
    return json({ error: 'method_not_allowed' }, 405)
  }
  if (path.endsWith('/api/jobs/status')) return json(status())
  if (path.endsWith('/api/jobs/search')) return search(new URL(request.url).searchParams)
  return json({ error: 'not_found' }, 404)
}
