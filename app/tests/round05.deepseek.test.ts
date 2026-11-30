// 指令 05B：DeepSeek 配置、官方端点限制、请求体、异常处理与持久化调用上限。全部离线，无真实模型调用。
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isOfficialDeepSeekBaseUrl, makeRealClient } from '../server/modelClient'
import { CallBudget } from '../server/callBudget'
import { DEFAULT_DEEPSEEK_BASE_URL, decideAiMode, readRuntimeConfig } from '../server/runtimeConfig'

const originalFetch = globalThis.fetch
const tempDirs: string[] = []

afterEach(() => {
  globalThis.fetch = originalFetch
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'offerpilot-budget-'))
  tempDirs.push(dir)
  return join(dir, 'usage.json')
}

describe('DeepSeek 服务端配置', () => {
  it('未填密钥时使用官方地址与 deepseek-flash，保持 Mock', () => {
    const cfg = readRuntimeConfig({})
    expect(cfg.apiBaseUrl).toBe(DEFAULT_DEEPSEEK_BASE_URL)
    expect(cfg.model).toBe('deepseek-flash')
    expect(cfg.realCallsEnabled).toBe(false)
    expect(cfg.maxTotalCalls).toBe(5)
    expect(cfg.dailyLimit).toBe(50)
    expect(cfg.port).toBe(8787)
    expect(decideAiMode(cfg).mode).toBe('mock')
  })

  it('即使密钥完整，未显式启用也保持 Mock', () => {
    const cfg = readRuntimeConfig({ AI_API_KEY: 'test-placeholder' })
    const decision = decideAiMode(cfg)
    expect(decision.mode).toBe('mock')
    expect(decision.note).toContain('默认关闭')
  })

  it('官方地址可用；调用上限硬限制为 5，输出与超时上限不放大', () => {
    const cfg = readRuntimeConfig({
      AI_API_BASE_URL: 'https://api.deepseek.com/v1',
      AI_API_BASE_URL_FALLBACK: 'https://fallback.example.invalid/v1',
      AI_API_KEY: 'test-placeholder',
      AI_REAL_CALLS_ENABLED: 'true',
      AI_MAX_TOTAL_CALLS: '999',
      AI_MAX_OUTPUT_TOKENS: '99999',
      AI_TIMEOUT_MS: '999999',
    })
    expect(cfg.apiBaseUrl).toBe('https://api.deepseek.com/v1')
    expect(cfg.maxTotalCalls).toBe(5)
    expect(cfg.maxOutputTokens).toBe(2048)
    expect(cfg.timeoutMs).toBe(35000)
    expect(decideAiMode(cfg).mode).toBe('real')
  })

  it('非官方地址即使配置密钥与开关也拒绝真实调用', () => {
    const cfg = readRuntimeConfig({
      AI_API_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      AI_API_KEY: 'test-placeholder',
      AI_REAL_CALLS_ENABLED: 'true',
    })
    const decision = decideAiMode(cfg)
    expect(decision.mode).toBe('mock')
    expect(decision.note).toContain('官方')
  })

  it('只接受 DeepSeek 官方 HTTPS 地址与受支持路径', () => {
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com')).toBe(true)
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com/')).toBe(true)
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com/v1')).toBe(true)
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com/v1/chat/completions')).toBe(true)
    expect(isOfficialDeepSeekBaseUrl('http://api.deepseek.com')).toBe(false)
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com.evil.example')).toBe(false)
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com@evil.example')).toBe(false)
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com:8443')).toBe(false)
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com/beta')).toBe(false)
  })
})

describe('DeepSeek Chat Completions 请求（离线 fetch 桩）', () => {
  const config = {
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'test-placeholder',
    model: 'deepseek-flash',
    timeoutMs: 1000,
    maxInputChars: 1000,
    maxOutputTokens: 1200,
  }

  it('发送 JSON Output、thinking disabled、max_tokens，并读取 usage', async () => {
    let url = ''
    let body: Record<string, unknown> = {}
    globalThis.fetch = (async (input, init) => {
      url = String(input)
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 120, completion_tokens: 30, total_tokens: 150,
          prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 100,
        },
      }), { status: 200 })
    }) as typeof fetch

    const client = makeRealClient(config)
    const r = await client('resume', '{"jd":"x","facts":[]}')
    expect(r.ok).toBe(true)
    expect(url).toBe('https://api.deepseek.com/chat/completions')
    expect(body.model).toBe('deepseek-flash')
    expect(body.max_tokens).toBe(1200)
    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body.response_format).toEqual({ type: 'json_object' })
    expect(body.enable_thinking).toBeUndefined()
    expect(body.messages).toHaveLength(2)
    expect(String((body.messages as { content: string }[])[0].content)).toContain('JSON')
    if (r.ok) {
      expect(r.finishReason).toBe('stop')
      expect(r.usage).toMatchObject({
        promptTokens: 120, completionTokens: 30, totalTokens: 150,
        cacheHitTokens: 20, cacheMissTokens: 100,
      })
    }
  })

  it('非官方地址不发送请求，避免密钥外泄', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as typeof fetch
    const client = makeRealClient({ ...config, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })
    const r = await client('notice', '{"rawText":"x"}')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('config')
    expect(called).toBe(false)
  })

  it('输入超限时不发请求', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as typeof fetch
    const client = makeRealClient({ ...config, maxInputChars: 10 })
    const r = await client('notice', '01234567890')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('input')
    expect(called).toBe(false)
  })

  it('finish_reason=length 视为截断，不采用不完整内容，但保留 usage', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"suggestions":[' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 100, completion_tokens: 1600, total_tokens: 1700 },
    }), { status: 200 })) as typeof fetch
    const r = await makeRealClient(config)('resume', '{"jd":"x","facts":[]}')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('truncated')
      expect(r.error).toContain('截断')
      expect(r.usage?.completionTokens).toBe(1600)
    }
  })

  it('空白内容视为 JSON 模式空响应，不自动重试', async () => {
    let calls = 0
    globalThis.fetch = (async () => {
      calls++
      return new Response(JSON.stringify({
        choices: [{ message: { content: '   \n' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 80, completion_tokens: 0, total_tokens: 80 },
      }), { status: 200 })
    }) as typeof fetch
    const r = await makeRealClient(config)('parse', '{"items":[{"text":"x"}]}')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('empty')
      expect(r.usage?.promptTokens).toBe(80)
    }
    expect(calls).toBe(1)
  })

  it('HTTP 失败返回 http，响应体不进入错误信息', async () => {
    globalThis.fetch = (async () => new Response('{"error":"secret-ish upstream detail"}', { status: 503 })) as typeof fetch
    const r = await makeRealClient(config)('notice', '{"rawText":"x"}')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('http')
      expect(r.error).toContain('503')
      expect(r.error).not.toContain('upstream detail')
    }
  })

  it('响应不是 JSON 时返回 protocol', async () => {
    globalThis.fetch = (async () => new Response('not-json', { status: 200 })) as typeof fetch
    const r = await makeRealClient(config)('notice', '{"rawText":"x"}')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('protocol')
  })
})

describe('真实调用总量预算', () => {
  it('最多 5 次，失败也占位，重启后不清零', () => {
    const file = tempFile()
    const first = new CallBudget(file, 5)
    for (let i = 1; i <= 5; i++) expect(first.tryReserve()).toBe(true)
    expect(first.tryReserve()).toBe(false)
    expect(first.snapshot()).toMatchObject({ used: 5, limit: 5, remaining: 0 })

    const restarted = new CallBudget(file, 5)
    expect(restarted.snapshot().used).toBe(5)
    expect(restarted.tryReserve()).toBe(false)
  })

  it('账本损坏时失败关闭，不重置为 0', () => {
    const file = tempFile()
    writeFileSync(file, '{broken')
    const budget = new CallBudget(file, 5)
    expect(budget.snapshot().used).toBe(5)
    expect(budget.snapshot().loadError).toContain('失败关闭')
    expect(budget.tryReserve()).toBe(false)
  })
})