// 岗位来源适配层：只按 JobHunter 的公开 HTTP 字段映射为 OfferPilot Job。
// 不抓取网页、不写入岗位库、不把来源方数据当作官方核验。
import type { Job } from './types'

export const JOBHUNTER_SOURCES = ['ncss', 'shixiseng', 'websites', 'api', 'sample'] as const
export type JobHunterSource = typeof JOBHUNTER_SOURCES[number]

const SOURCE_LABELS: Record<string, string> = {
  ncss: '国家大学生就业服务平台',
  shixiseng: '实习僧',
  websites: '企业官网',
  api: '平台接口',
  sample: '虚构示例',
  manual: '手动录入',
}

export interface JobSearchQuery {
  keyword?: string
  location?: string
  source?: string
  jobType?: string
  page?: number
  perPage?: number
}

// “AI 应用”与“AI应用”应命中同一批岗位：只移除中英文/数字与中文之间的空格，保留英文词组内部的空格。
export function normalizeJobKeyword(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?<=[A-Za-z0-9+#.])\s+(?=[\u3400-\u9fff])/g, '')
    .replace(/(?<=[\u3400-\u9fff])\s+(?=[A-Za-z0-9+#.])/g, '')
    .replace(/(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '')
}

export interface JobSearchItem {
  stableId: string
  externalId: string
  source: string
  sourceLabel: string
  company: string
  title: string
  region: string
  salaryText: string
  jobType: string
  jobTypeLabel: string
  education: string
  publishedAt: string
  sourceUrl: string
  jdOriginal?: string
  fetchedAt: string
  isDemo: boolean
  verified: false
}

export interface JobSearchResult {
  items: JobSearchItem[]
  total: number
  page: number
  perPage: number
  fetchedAt: string
  note: string
}

export interface JobSourceStatus {
  available: boolean
  service: 'jobhunter'
  kind?: 'live' | 'snapshot' | 'examples'
  baseUrl: string
  total: number | null
  snapshotAt?: string
  publishedThrough?: string
  note: string
  fetchedAt: string
}

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? (source || '来源未标注')
}

export function jobTypeLabel(jobType: string): string {
  const normalized = jobType.trim().toLowerCase()
  if (normalized === 'intern') return '实习'
  if (normalized === 'graduate') return '校招'
  return jobType.trim() || '类型未提供'
}

// FNV-1a 32 位：同一来源 + 外部 ID（或 URL）得到稳定 Job ID，重复导入幂等。
export function stableJobId(source: string, externalId: string, sourceUrl: string): string {
  const seed = `${source}|${externalId || sourceUrl}`.trim().toLowerCase()
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `J-TH-${(hash >>> 0).toString(36).toUpperCase()}`
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export function normalizeSourceUrl(value: string): string {
  if (!isHttpUrl(value)) return ''
  const url = new URL(value)
  url.hash = ''
  if (url.pathname.endsWith('/') && url.pathname !== '/') url.pathname = url.pathname.slice(0, -1)
  return url.toString()
}

function text(raw: Record<string, unknown>, key: string): string {
  const v = raw[key]
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return ''
}

function isSampleRecord(raw: Record<string, unknown>, url: string): boolean {
  if (raw.dataType === 'SAMPLE_NOT_FOR_REAL_DELIVERY' || raw.platform === 'SAMPLE') return true
  try {
    return /(^|\.)example\.(com|org)$/i.test(new URL(url).hostname)
  } catch {
    return false
  }
}

function clampText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

// JobHunter /api/jobs 单项 → JobSearchItem。缺少公司或职位时丢弃，其余缺失字段保留空值。
export function mapJobHunterJob(raw: unknown, fetchedAt = new Date().toISOString()): JobSearchItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const company = text(r, 'company_name')
  const title = text(r, 'job_title')
  if (!company || !title) return null
  const source = text(r, 'source') || 'jobhunter'
  const externalId = text(r, 'id')
  const url = text(r, 'job_url')
  const sourceUrl = isHttpUrl(url) ? url : ''
  return {
    stableId: stableJobId(source, externalId, sourceUrl),
    externalId,
    source,
    sourceLabel: sourceLabel(source),
    company,
    title,
    region: text(r, 'location'),
    salaryText: text(r, 'salary'),
    jobType: text(r, 'job_type'),
    jobTypeLabel: jobTypeLabel(text(r, 'job_type')),
    education: text(r, 'education'),
    publishedAt: text(r, 'publish_date'),
    sourceUrl,
    jdOriginal: clampText(text(r, 'job_desc'), 20_000),
    fetchedAt,
    isDemo: isSampleRecord(r, sourceUrl),
    verified: false,
  }
}

export function findExistingJob(jobs: Job[], item: Pick<JobSearchItem, 'stableId' | 'sourceUrl' | 'externalId' | 'source'>): Job | undefined {
  const byId = jobs.find(j => j.id === item.stableId)
  if (byId) return byId
  const url = normalizeSourceUrl(item.sourceUrl)
  if (url) {
    const byUrl = jobs.find(j => normalizeSourceUrl(j.sourceUrl) === url)
    if (byUrl) return byUrl
  }
  if (item.externalId) {
    return jobs.find(j => j.externalId === item.externalId && j.source === item.source)
  }
  return undefined
}

export function toJobInput(item: JobSearchItem): Omit<Job, 'verified'> & { verified: false } {
  return {
    id: item.stableId,
    company: item.company,
    title: item.title,
    region: item.region,
    jdOriginal: item.jdOriginal ?? '',
    sourceUrl: item.sourceUrl,
    verified: false,
    isDemo: item.isDemo,
    source: item.source,
    sourceLabel: item.sourceLabel,
    externalId: item.externalId,
    salaryText: item.salaryText,
    jobType: item.jobType,
    education: item.education,
    publishedAt: item.publishedAt,
    sourceFetchedAt: item.fetchedAt,
  }
}

export function manualJobInput(form: {
  company: string
  title: string
  region: string
  jdOriginal: string
  sourceUrl: string
}, opts: { isDemo: boolean; now?: string }): Omit<Job, 'verified' | 'id'> & { verified: false } {
  return {
    company: form.company.trim(),
    title: form.title.trim(),
    region: form.region.trim(),
    jdOriginal: form.jdOriginal.trim(),
    sourceUrl: isHttpUrl(form.sourceUrl) ? form.sourceUrl.trim() : '',
    verified: false,
    isDemo: opts.isDemo,
    source: 'manual',
    sourceLabel: sourceLabel('manual'),
    sourceFetchedAt: opts.now ?? new Date().toISOString(),
  }
}
