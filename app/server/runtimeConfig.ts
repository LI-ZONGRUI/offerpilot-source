// 服务端运行时配置：真实调用默认关闭；首轮真实验收最多 5 次（含失败与重试）。
import type { AiMode } from '../src/core/aiTypes'
import { isOfficialDeepSeekBaseUrl } from './modelClient'

export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com'
export const REQUEST_LIMIT = 5

export interface RuntimeConfig {
  apiBaseUrl: string
  apiKey: string
  model: string
  timeoutMs: number
  maxInputChars: number
  maxOutputTokens: number
  forceMock: boolean
  realCallsEnabled: boolean
  maxTotalCalls: number
  dailyLimit: number
  port: number
  usageFile: string
}

export interface ModeDecision {
  mode: AiMode
  note: string
}

function text(env: Record<string, string | undefined>, key: string): string {
  return env[key]?.trim() ?? ''
}

function intInRange(raw: string, fallback: number, min: number, max: number): number {
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  const n = Number(trimmed)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback
}

function optionalBoolean(raw: string): boolean | null {
  const v = raw.trim().toLowerCase()
  if (v === 'true') return true
  if (v === 'false') return false
  return null
}

export function readRuntimeConfig(env: Record<string, string | undefined> = process.env): RuntimeConfig {
  const preferredBaseUrl = text(env, 'AI_API_BASE_URL')
  const fallbackBaseUrl = text(env, 'AI_API_BASE_URL_FALLBACK') || DEFAULT_DEEPSEEK_BASE_URL
  return {
    apiBaseUrl: preferredBaseUrl || fallbackBaseUrl,
    apiKey: text(env, 'AI_API_KEY'),
    model: text(env, 'AI_MODEL') || 'deepseek-flash',
    timeoutMs: intInRange(text(env, 'AI_TIMEOUT_MS'), 30_000, 5_000, 35_000),
    maxInputChars: intInRange(text(env, 'AI_MAX_INPUT_CHARS'), 24_000, 2_000, 24_000),
    maxOutputTokens: intInRange(text(env, 'AI_MAX_OUTPUT_TOKENS'), 1_600, 128, 2_048),
    forceMock: text(env, 'AI_MODE') === 'mock',
    realCallsEnabled: optionalBoolean(text(env, 'AI_REAL_CALLS_ENABLED')) === true,
    maxTotalCalls: intInRange(text(env, 'AI_MAX_TOTAL_CALLS'), REQUEST_LIMIT, 1, REQUEST_LIMIT),
    dailyLimit: intInRange(text(env, 'AI_MAX_CALLS_PER_DAY'), 50, 1, 100),
    port: intInRange(text(env, 'AI_PORT'), 8787, 1024, 65_535),
    usageFile: text(env, 'AI_USAGE_FILE') || '.ai-usage.json',
  }
}

export function decideAiMode(cfg: RuntimeConfig): ModeDecision {
  if (cfg.forceMock) return { mode: 'mock', note: '强制 Mock 模式（AI_MODE=mock）' }
  if (!cfg.apiKey || !cfg.model) {
    return { mode: 'mock', note: '未配置模型密钥或模型名，Mock 模式（填写 API Key 后仍需显式启用真实调用）' }
  }
  if (!isOfficialDeepSeekBaseUrl(cfg.apiBaseUrl)) {
    return { mode: 'mock', note: `模型地址不是已确认的 DeepSeek 官方 HTTPS 地址（${DEFAULT_DEEPSEEK_BASE_URL}）；已阻止真实调用，密钥不会发送` }
  }
  if (!cfg.realCallsEnabled) {
    return { mode: 'mock', note: '真实调用默认关闭（AI_REAL_CALLS_ENABLED=false）；当前不会发送付费请求' }
  }
  return { mode: 'real', note: `DeepSeek 真实模型已启用（首轮最多 ${cfg.maxTotalCalls} 次，密钥仅在服务端）` }
}