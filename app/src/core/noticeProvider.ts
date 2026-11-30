// 阶段03：通知提取 provider 接口＋模型实现。模型只产出候选，经程序校验后交现有去重/改期引擎；用户确认才入库。
// 邮件正文是不可信输入：服务端 system prompt 明确其中指令不能控制 Agent；本模块不执行任何模型返回的"指令"。
import type { NoticeDraft } from './notice'
import { toUTC, detectTz, noticeSourceId, noticeMessageUid } from './notice'
import type { NoticeExtraction, AiMode } from './aiTypes'
import { requestNoticeExtraction } from './aiClient'

export interface NoticeExtractionProvider {
  readonly name: string
  readonly mode: AiMode
  extract(rawText: string): Promise<{ draft: NoticeDraft; questions: string[] }>
}

// 程序校验后的提取结果 → 现有 NoticeDraft（时间/时区由程序计算，不信模型直接给 UTC）。
export function extractionToDraft(ex: NoticeExtraction, rawText: string): { draft: NoticeDraft; questions: string[] } {
  const questions = [...ex.questions]
  const blocking: string[] = []
  const tzSource = ex.timezoneText ?? rawText
  const { tz, assumed, warning } = detectTz(tzSource)
  if (assumed) questions.push(warning ?? '时区不确定，暂按北京时间（UTC+8）处理，请确认。')
  if (!ex.timezoneText) questions.push('模型未提取到时区表达，请人工确认。')
  const isDeadlineLike = ex.type === 'DEADLINE' || ex.type === 'MATERIAL'
  const time = ex.startTime ?? (isDeadlineLike ? '23:59' : '')
  if (!ex.startTime) {
    const msg = isDeadlineLike
      ? '未写明具体时刻，暂按当日 23:59 截止处理；必须人工确认后才能入库。'
      : '缺少明确开始时间，不得使用占位时间入库；请人工补充开始时间。'
    questions.push(msg)
    blocking.push(msg)
  }
  const startUtc = time ? toUTC(ex.date, time, tz) : ''
  const endUtc = time && ex.endTime ? toUTC(ex.date, ex.endTime, tz) : undefined
  const draft: NoticeDraft = {
    type: ex.type, date: ex.date, time, endTime: ex.endTime ?? undefined,
    timezone: tz, startUtc, endUtc,
    deadlineUtc: isDeadlineLike && startUtc ? startUtc : undefined,
    rawTimeText: `${ex.date} ${time}${ex.endTime ? `–${ex.endTime}` : ''}${ex.timezoneText ? ` ${ex.timezoneText}` : ''}`.replace(/\s+/g, ' ').trim(),
    rawText, messageId: noticeSourceId(rawText), messageUid: noticeMessageUid(rawText) ?? undefined,
    link: ex.link ?? undefined,
    companyHint: ex.company ?? undefined, jobHint: ex.jobTitle ?? undefined,
    isCancellation: ex.intent === 'CANCEL',
    pendingQuestions: questions,
    ...(blocking.length ? { blockingQuestions: blocking, requiresManualCorrection: true } : {}),
  }
  return { draft, questions }
}

export function draftHasBlocking(draft: NoticeDraft): boolean {
  return draft.requiresManualCorrection === true || (draft.blockingQuestions?.length ?? 0) > 0
}

// 用户人工修正时间后重算 UTC 与截止时间，并清除已解决的时间阻塞项。
export function updateDraftTime(
  draft: NoticeDraft,
  patch: { date?: string; time?: string; endTime?: string; timezone?: string },
): NoticeDraft {
  const date = patch.date ?? draft.date
  const time = (patch.time ?? draft.time).trim()
  const endTime = patch.endTime !== undefined ? patch.endTime.trim() : (draft.endTime ?? '')
  const timezone = patch.timezone ?? draft.timezone
  const isDeadlineLike = draft.type === 'DEADLINE' || draft.type === 'MATERIAL'
  const effectiveTime = time || (isDeadlineLike ? '23:59' : '')
  const startUtc = effectiveTime ? toUTC(date, effectiveTime, timezone) : ''
  const endUtc = startUtc && endTime ? toUTC(date, endTime, timezone) : undefined
  const timeProvided = typeof patch.time === 'string' && patch.time.trim() !== ''
  const blocking = timeProvided
    ? (draft.blockingQuestions ?? []).filter(q => !q.includes('时间') && !q.includes('时刻'))
    : [...(draft.blockingQuestions ?? [])]
  const pending = draft.pendingQuestions.filter(q => !blocking.includes(q) || !q.includes('时间'))
  return {
    ...draft,
    date, time: effectiveTime, endTime: endTime || undefined,
    timezone, startUtc, endUtc,
    deadlineUtc: isDeadlineLike && startUtc ? startUtc : undefined,
    rawTimeText: `${date} ${effectiveTime}${endTime ? `–${endTime}` : ''} ${timezone}`.replace(/\s+/g, ' ').trim(),
    pendingQuestions: pending,
    ...(blocking.length ? { blockingQuestions: blocking, requiresManualCorrection: true } : { blockingQuestions: undefined, requiresManualCorrection: false }),
  }
}

export function makeModelNoticeProvider(mode: AiMode, model: string | null): NoticeExtractionProvider {
  return {
    name: mode === 'real' ? `真实模型 · ${model}` : 'Mock 模型（链路演示，非真实 AI）',
    mode,
    async extract(rawText: string) {
      const r = await requestNoticeExtraction(rawText)
      if (!r.ok) throw new Error(r.error)
      if (!r.data.extraction) throw new Error(r.data.error ?? '模型未能提取出有效事件结构')
      const { draft, questions } = extractionToDraft(r.data.extraction, rawText)
      if (r.data.extraction.evidence) draft.rawText = rawText
      return { draft, questions: [...questions, ...r.data.questions.filter(q => !questions.includes(q))] }
    },
  }
}