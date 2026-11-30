// 受控岗位来源适配器：只允许回环地址的 JobHunter HTTP API，只读检索，不触发采集、不接收凭据。
import {
  JOBHUNTER_SOURCES,
  mapJobHunterJob,
  normalizeJobKeyword,
  type JobSearchItem,
  type JobSearchQuery,
  type JobSearchResult,
  type JobSourceStatus,
} from '../src/core/jobSource'

const DEFAULT_BASE_URL = 'http://127.0.0.1:5003'
const DEFAULT_TIMEOUT_MS = 4_000

export class JobSourceError extends Error {
  constructor(public code: string, message: string, public status = 503) {
    super(message)
  }
}

export function resolveJobHunterBase(raw: string | undefined, env: Record<string, string | undefined> = process.env): URL {
  const value = (raw ?? env.JOBHUNTER_BASE_URL ?? '').trim() || DEFAULT_BASE_URL
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new JobSourceError('JOBHUNTER_URL_INVALID', 'JOBHUNTER_BASE_URL 不是合法地址', 500)
  }
  if (url.protocol !== 'http:') throw new JobSourceError('JOBHUNTER_URL_INVALID', 'JobHunter 地址必须是本机 http 地址', 500)
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw new JobSourceError('JOBHUNTER_URL_INVALID', 'JobHunter 只允许 127.0.0.1 / localhost，拒绝远程或非回环地址', 500)
  }
  if (url.username || url.password) throw new JobSourceError('JOBHUNTER_URL_INVALID', 'JobHunter 地址不得包含用户名或密码', 500)
  if (url.pathname !== '/' && url.pathname !== '') throw new JobSourceError('JOBHUNTER_URL_INVALID', 'JobHunter 地址不得包含路径', 500)
  if (url.search || url.hash) throw new JobSourceError('JOBHUNTER_URL_INVALID', 'JobHunter 地址不得包含查询或片段', 500)
  return new URL(url.origin)
}

function timeoutMs(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.JOBHUNTER_TIMEOUT_MS ?? '')
  return Number.isFinite(n) ? Math.min(10_000, Math.max(1_000, Math.floor(n))) : DEFAULT_TIMEOUT_MS
}

function clamp(value: string | undefined, max: number): string {
  return (value ?? '').trim().slice(0, max)
}

function pageValue(value: string | number | undefined, fallback: number, max: number): number {
  if (value === undefined || value === '') return fallback
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(1, Math.floor(n)))
}

function safeNote(error: unknown): string {
  if (error instanceof JobSourceError) return error.message
  if ((error as Error)?.name === 'TimeoutError') return '连接 JobHunter 超时'
  if ((error as Error)?.name === 'AbortError') return '连接 JobHunter 超时'
  return 'JobHunter 本地服务不可用（请确认 127.0.0.1:5003 已启动）'
}

async function fetchJson(url: URL, fetcher: typeof fetch): Promise<unknown> {
  const resp = await fetcher(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs()),
  })
  if (!resp.ok) throw new JobSourceError('JOBHUNTER_HTTP_ERROR', `JobHunter 返回 HTTP ${resp.status}`, 503)
  try {
    return await resp.json()
  } catch {
    throw new JobSourceError('JOBHUNTER_RESPONSE_INVALID', 'JobHunter 返回的不是合法 JSON', 503)
  }
}

export function normalizeQuery(input: Record<string, string | undefined>): Required<Pick<JobSearchQuery, 'keyword' | 'location' | 'source' | 'jobType' | 'page' | 'perPage'>> {
  const source = clamp(input.source, 40)
  if (source && !JOBHUNTER_SOURCES.includes(source as typeof JOBHUNTER_SOURCES[number])) {
    throw new JobSourceError('JOBHUNTER_SOURCE_INVALID', `不支持的来源：${source}`, 400)
  }
  return {
    keyword: clamp(normalizeJobKeyword(input.keyword ?? ''), 80),
    location: clamp(input.location, 80),
    source,
    jobType: ['intern', 'graduate', 'all'].includes(input.jobType ?? '') ? input.jobType! : '',
    page: pageValue(input.page, 1, 100),
    perPage: pageValue(input.perPage, 20, 50),
  }
}

export async function searchJobHunter(
  input: Record<string, string | undefined>,
  opts: { env?: Record<string, string | undefined>; fetcher?: typeof fetch } = {},
): Promise<JobSearchResult> {
  const query = normalizeQuery(input)
  const base = resolveJobHunterBase(undefined, opts.env)
  const url = new URL('/api/jobs', base)
  if (query.keyword) url.searchParams.set('keyword', query.keyword)
  if (query.location) url.searchParams.set('location', query.location)
  if (query.source) url.searchParams.set('source', query.source)
  if (query.jobType) url.searchParams.set('job_type', query.jobType)
  url.searchParams.set('page', String(query.page))
  url.searchParams.set('per_page', String(query.perPage))

  const raw = await fetchJson(url, opts.fetcher ?? fetch)
  if (!raw || typeof raw !== 'object') throw new JobSourceError('JOBHUNTER_RESPONSE_INVALID', 'JobHunter 岗位响应格式不正确')
  const record = raw as Record<string, unknown>
  if (!Array.isArray(record.data)) throw new JobSourceError('JOBHUNTER_RESPONSE_INVALID', 'JobHunter 岗位响应缺少 data 数组')
  const fetchedAt = new Date().toISOString()
  const items: JobSearchItem[] = []
  for (const row of record.data) {
    const item = mapJobHunterJob(row, fetchedAt)
    if (item) items.push(item)
  }
  const total = typeof record.total === 'number' && Number.isFinite(record.total) ? record.total : items.length
  return {
    items,
    total,
    page: typeof record.page === 'number' ? record.page : query.page,
    perPage: typeof record.per_page === 'number' ? record.per_page : query.perPage,
    fetchedAt,
    note: '只检索 JobHunter 本机已采集数据；来源方字段未经本应用官方核验，采集受目标网站条款约束。',
  }
}

export async function getJobSourceStatus(opts: { env?: Record<string, string | undefined>; fetcher?: typeof fetch } = {}): Promise<JobSourceStatus> {
  const fetchedAt = new Date().toISOString()
  let base: URL
  try {
    base = resolveJobHunterBase(undefined, opts.env)
  } catch (error) {
    return {
      available: false, service: 'jobhunter', kind: 'live', baseUrl: '', total: null,
      note: safeNote(error), fetchedAt,
    }
  }
  try {
    const url = new URL('/api/jobs', base)
    url.searchParams.set('page', '1')
    url.searchParams.set('per_page', '1')
    const raw = await fetchJson(url, opts.fetcher ?? fetch)
    const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
    if (!Array.isArray(record.data)) throw new JobSourceError('JOBHUNTER_RESPONSE_INVALID', 'JobHunter 响应格式不正确')
    const total = typeof record.total === 'number' && Number.isFinite(record.total) ? record.total : null
    return {
      available: true, service: 'jobhunter', kind: 'live', baseUrl: base.origin, total,
      note: 'JobHunter 本地服务已连接；本应用只读检索，不自动触发采集。', fetchedAt,
    }
  } catch (error) {
    return {
      available: false, service: 'jobhunter', baseUrl: base.origin, total: null,
      note: safeNote(error), fetchedAt,
    }
  }
}
