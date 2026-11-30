import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

if (process.env.JOB_SNAPSHOT_RIGHTS_CONFIRMED !== '1') {
  throw new Error('Job snapshot redistribution rights are not confirmed; public export is disabled')
}

const rawBase = process.env.JOBHUNTER_BASE_URL?.trim() || 'http://127.0.0.1:5003'
const base = new URL(rawBase)
if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(base.hostname)
  || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
  throw new Error('JobHunter snapshot export only accepts a loopback HTTP origin')
}

const sourceNames = new Map([
  ['国家平台', 'ncss'],
  ['ncss', 'ncss'],
  ['实习僧', 'shixiseng'],
  ['shixiseng', 'shixiseng'],
  ['企业官网', 'websites'],
  ['websites', 'websites'],
  ['api', 'api'],
])

async function fetchPage(page) {
  const url = new URL('/api/jobs', base)
  url.searchParams.set('page', String(page))
  url.searchParams.set('per_page', '50')
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`JobHunter returned HTTP ${response.status}`)
  const body = await response.json()
  if (!Array.isArray(body.data) || !Number.isFinite(body.total)) {
    throw new Error('JobHunter returned an invalid jobs response')
  }
  return body
}

const rows = []
const seen = new Set()
for (let page = 1; ; page++) {
  const body = await fetchPage(page)
  for (const row of body.data) {
    const source = sourceNames.get(String(row.source ?? '').trim())
    const externalId = String(row.id ?? '').trim()
    const company = String(row.company_name ?? '').trim()
    const title = String(row.job_title ?? '').trim()
    const sourceUrlValue = String(row.job_url ?? '').trim()
    let sourceUrl = ''
    let host = ''
    try {
      const parsed = new URL(sourceUrlValue)
      sourceUrl = parsed.toString()
      host = parsed.hostname
    } catch {
      throw new Error('Snapshot contains an invalid source URL')
    }
    if (!source || !externalId || !company || !title || !sourceUrl.startsWith('https://')
      || !(host === 'ncss.cn' || host.endsWith('.ncss.cn'))) {
      throw new Error('Snapshot contains a row outside the approved public-source contract')
    }
    const key = `${source}|${externalId}`
    if (seen.has(key)) throw new Error(`Duplicate snapshot job: ${key}`)
    seen.add(key)
    rows.push({
      id: externalId,
      source,
      company,
      title,
      location: String(row.location ?? '').trim(),
      salary: String(row.salary ?? '').trim(),
      jobType: String(row.job_type ?? '').trim(),
      education: String(row.education ?? '').trim(),
      publishedAt: String(row.publish_date ?? '').trim(),
      sourceUrl,
      jdOriginal: '',
    })
  }
  if (page * body.per_page >= body.total) break
  if (page > 100) throw new Error('JobHunter pagination did not terminate')
}

if (!rows.length) throw new Error('JobHunter snapshot is empty')
const snapshot = {
  generatedAt: new Date().toISOString(),
  publishedThrough: rows.map(row => row.publishedAt).filter(Boolean).sort().at(-1) || '',
  rightsStatus: 'CONFIRMED_BY_OPERATOR',
  distributionMode: 'METADATA_ONLY',
  note: '岗位元数据快照；不包含 JD 正文，不实时抓取。发布前仍须由运营者确认元数据展示与来源链接授权。',
  jobs: rows,
}
const output = `export interface SnapshotJob {\n${Object.keys(rows[0]).map(key => `  ${key}: string`).join('\n')}\n}\n\nexport const jobSnapshot = ${JSON.stringify(snapshot, null, 2)} as const\n`
await writeFile(resolve(import.meta.dirname, '../functions/jobs.ts'), output)
console.log(JSON.stringify({ count: rows.length, generatedAt: snapshot.generatedAt, publishedThrough: snapshot.publishedThrough }))
