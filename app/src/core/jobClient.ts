// 前端岗位来源客户端：开发访问本机 /api，生产访问同源 Functions；不直连第三方站点。
import { normalizeJobKeyword, type JobSearchQuery, type JobSearchResult, type JobSourceStatus } from './jobSource'

const configuredBase = import.meta.env.VITE_JOB_API_BASE?.trim()
const JOB_API_BASE = (configuredBase || (import.meta.env.DEV ? '/api' : '/functions/v1/app')).replace(/\/+$/, '')

export type JobResult<T> = { ok: true; data: T } | { ok: false; error: string; note?: string }

async function getJson<T>(path: string, timeoutMs: number): Promise<JobResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const resp = await fetch(path, { signal: controller.signal, headers: { Accept: 'application/json' } })
    const data = await resp.json().catch(() => ({})) as T & { error?: string; note?: string }
    if (!resp.ok) {
      return { ok: false, error: data?.error || '搜索服务暂时异常，请稍后重试。', note: data?.note }
    }
    if (data && typeof data === 'object' && 'error' in data && data.error) {
      return { ok: false, error: String(data.error), note: data.note }
    }
    return { ok: true, data }
  } catch (e) {
    if ((e as Error).name === 'AbortError') return { ok: false, error: '搜索超时，请稍后重试。' }
    return { ok: false, error: '搜索服务暂不可用，仍可手动导入岗位。' }
  } finally {
    clearTimeout(timer)
  }
}

export function getJobSourceStatus(): Promise<JobResult<JobSourceStatus>> {
  return getJson<JobSourceStatus>(`${JOB_API_BASE}/api/jobs/status`, 6_000)
}

export function searchJobs(query: JobSearchQuery): Promise<JobResult<JobSearchResult>> {
  const params = new URLSearchParams()
  const keyword = query.keyword ? normalizeJobKeyword(query.keyword) : ''
  if (keyword) params.set('keyword', keyword)
  if (query.location?.trim()) params.set('location', query.location.trim())
  if (query.source) params.set('source', query.source)
  if (query.jobType) params.set('jobType', query.jobType)
  if (query.page) params.set('page', String(query.page))
  if (query.perPage) params.set('perPage', String(query.perPage))
  return getJson<JobSearchResult>(`${JOB_API_BASE}/api/jobs/search?${params.toString()}`, 12_000)
}
