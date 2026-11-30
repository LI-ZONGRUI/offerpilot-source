// 简历版本 JSON 导出：只保留明确的版本字段白名单。
// 不直接输出内部事实对象、来源原文或审核建议 ID；联系方式仅在明确授权时进入 person 字段。
import type { FactRef, FactType, PersonBasic, ResumeVersion } from './types'
import { ExportBlockedError } from './exportPrivacy'

export const VERSION_EXPORT_SCHEMA = 'offerpilot.resume-version/v0.3'

export interface VersionExport {
  schema: typeof VERSION_EXPORT_SCHEMA
  exportedAt: string
  id: string
  name: string
  jobId: string | null
  lang: 'zh' | 'en'
  template: 'single-column'
  confirmedAt: string
  isDemo: boolean
  factRefs: { factId: string; revision: number }[]
  contentSnapshot: {
    factId: string
    revision: number
    type: FactType
    title: string
    org: string
    dateRange: string
    text: string
  }[]
  reviewedContent: {
    factId: string
    revision: number
    finalText: string
    changeReason: string
    decision: 'ACCEPTED' | 'EDITED'
  }[]
  person: {
    name: string
    school: string
    degree: string
    expectedGraduation: string
    jobIntention: string
    email?: string
    phone?: string
    isDemo?: boolean
  } | null
  personFrozen: boolean
  contactAuthorized: boolean
  containsDemoData: boolean
}

function personExport(p: PersonBasic | undefined, contactAuthorized: boolean): VersionExport['person'] {
  if (!p) return null
  return {
    name: p.name,
    school: p.school,
    degree: p.degree,
    expectedGraduation: p.expectedGraduation,
    jobIntention: p.jobIntention,
    ...(contactAuthorized ? { email: p.email, phone: p.phone } : {}),
    isDemo: p.isDemo,
  }
}

export function buildVersionExport(
  v: ResumeVersion,
  opts: { contactAuthorized?: boolean; jobId?: string; exportedAt?: string } = {},
): VersionExport {
  if (opts.jobId && v.jobId !== opts.jobId) {
    throw new ExportBlockedError('该简历版本不属于当前岗位，已阻止导出。')
  }
  const contactAuthorized = opts.contactAuthorized === true
  const refs: FactRef[] = v.factRefs.map(r => ({ factId: r.factId, revision: r.revision }))
  return {
    schema: VERSION_EXPORT_SCHEMA,
    exportedAt: opts.exportedAt ?? new Date().toISOString(),
    id: v.id,
    name: v.name,
    jobId: v.jobId,
    lang: v.lang,
    template: v.template,
    confirmedAt: v.confirmedAt,
    isDemo: v.isDemo === true,
    factRefs: refs,
    contentSnapshot: v.contentSnapshot.map(f => ({
      factId: f.factId, revision: f.revision, type: f.type,
      title: f.title, org: f.org, dateRange: f.dateRange, text: f.text,
    })),
    reviewedContent: (v.reviewedContent ?? [])
      .filter(r => r.decision === 'ACCEPTED' || r.decision === 'EDITED')
      .map(r => ({ factId: r.factId, revision: r.revision, finalText: r.finalText, changeReason: r.changeReason, decision: r.decision as 'ACCEPTED' | 'EDITED' })),
    person: personExport(v.personSnapshot, contactAuthorized),
    personFrozen: !!v.personSnapshot,
    contactAuthorized,
    containsDemoData: v.isDemo === true || v.personSnapshot?.isDemo === true,
  }
}
