// 纯函数请求门：阻止 DNS rebinding / 跨站请求写入本地 AI 服务。
// 只接受 localhost / 127.0.0.1 的 Host 与 Origin，POST 仅接受 JSON，未知路由一律 404。

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])
const KNOWN_GET_ROUTES = new Set([
  '/api/ai/status',
  '/api/jobs/status',
  '/api/jobs/search',
])
const KNOWN_POST_ROUTES = new Set([
  '/api/ai/resume-suggestions',
  '/api/ai/notice-extract',
  '/api/ai/parse-assist',
  '/api/ai/agent-plan',
  '/api/ai/interview-turn',
])

type HeaderValue = string | string[] | undefined

function headerValue(headers: Record<string, HeaderValue>, name: string): string | undefined {
  const key = Object.keys(headers).find(k => k.toLowerCase() === name)
  if (!key) return undefined
  const v = headers[key]
  return Array.isArray(v) ? v[0] : v
}

function hostnameOfHost(host: string): string | null {
  try {
    return new URL(`http://${host}`).hostname
  } catch {
    return null
  }
}

function hostnameOfOrigin(origin: string): string | null {
  try {
    return new URL(origin).hostname
  } catch {
    return null
  }
}

export function checkLocalRequest(input: {
  method?: string
  url?: string
  headers: Record<string, HeaderValue>
}): { ok: true } | { ok: false; status: number; error: string } {
  const host = headerValue(input.headers, 'host')
  if (!host) return { ok: false, status: 403, error: 'missing host' }
  const hostname = hostnameOfHost(host)
  if (!hostname || !LOCAL_HOSTS.has(hostname)) {
    return { ok: false, status: 403, error: 'host not allowed' }
  }

  const origin = headerValue(input.headers, 'origin')
  if (origin !== undefined) {
    const originHost = hostnameOfOrigin(origin)
    if (!originHost || !LOCAL_HOSTS.has(originHost)) {
      return { ok: false, status: 403, error: 'origin not allowed' }
    }
  }

  const method = (input.method ?? 'GET').toUpperCase()
  const path = (input.url ?? '/').split('?')[0]

  if (method === 'GET' && KNOWN_GET_ROUTES.has(path)) return { ok: true }
  if (method === 'POST' && KNOWN_POST_ROUTES.has(path)) {
    const contentType = headerValue(input.headers, 'content-type') ?? ''
    const mediaType = contentType.split(';')[0].trim().toLowerCase()
    if (mediaType !== 'application/json') {
      return { ok: false, status: 415, error: 'content-type must be application/json' }
    }
    return { ok: true }
  }

  return { ok: false, status: 404, error: 'not found' }
}