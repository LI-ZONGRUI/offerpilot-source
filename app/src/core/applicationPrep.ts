// 投递准备单：只汇总已冻结版本、已确认字段与 L1/L2/L3 边界，不提交、不登录、不写回执。
import type { AppState, Application, Job, ResumeVersion } from './types'
import { buildFieldsExport, type FieldsExport } from './exportFields'
import { sanitizeExportPayload } from './exportPrivacy'
import { isHttpUrl, sourceLabel } from './jobSource'

export const PREP_SCHEMA = 'offerpilot.application-prep/v0.1'

export interface ApplicationPrep {
  schema: typeof PREP_SCHEMA
  exportedAt: string
  job: {
    id: string
    company: string
    title: string
    region: string
    sourceUrl: string
    source: string
    sourceLabel: string
    verified: boolean
    isDemo: boolean
  }
  resumeVersion: {
    id: string
    name: string
    jobId: string | null
    lang: 'zh' | 'en'
    confirmedAt: string
    factCount: number
    reviewedCount: number
    isDemo: boolean
  }
  application: { id: string; submissionState: Application['submissionState']; progressStage: Application['progressStage'] } | null
  fields: FieldsExport
  steps: {
    level: 'L1' | 'L2' | 'L3'
    label: string
    available: boolean
    note: string
  }[]
  submitted: false
  officialReceipt: false
  containsDemoData: boolean
  constraints: string[]
}

export type ApplicationPrepResult =
  | { ok: true; prep: ApplicationPrep; job: Job; version: ResumeVersion; application: Application | null }
  | { ok: false; error: string }

export function buildApplicationPrep(
  state: AppState,
  input: {
    jobId: string
    resumeVersionId: string
    applicationId?: string
    includeDemo: boolean
    contactAuthorized?: boolean
    now?: string
  },
): ApplicationPrepResult {
  const job = state.jobs.find(j => j.id === input.jobId)
  if (!job) return { ok: false, error: `岗位 ${input.jobId} 不存在。` }
  const version = state.versions.find(v => v.id === input.resumeVersionId)
  if (!version) return { ok: false, error: `简历版本 ${input.resumeVersionId} 不存在。` }
  if (version.jobId === null) return { ok: false, error: '母版简历不能作为投递附件；请先为该岗位冻结定制版本。' }
  if (version.jobId !== job.id) {
    return { ok: false, error: `版本 ${version.id} 绑定岗位 ${version.jobId}，不能用于岗位 ${job.id}。` }
  }
  // 新建版本未必带 isDemo 标记；只拒绝“明确相反”的身份，避免演示链路的正常冻结版本被误杀。
  const versionExplicitlyNonDemo = version.isDemo === false
  const versionExplicitlyDemo = version.isDemo === true
  if ((job.isDemo === true && versionExplicitlyNonDemo) || (job.isDemo !== true && versionExplicitlyDemo)) {
    return { ok: false, error: '岗位与简历版本的演示身份不一致，已拒绝生成投递准备单。' }
  }
  const application = input.applicationId
    ? state.applications.find(a => a.id === input.applicationId) ?? null
    : null
  if (input.applicationId && !application) return { ok: false, error: `申请 ${input.applicationId} 不存在。` }
  if (application) {
    if (application.jobId !== job.id) return { ok: false, error: `申请 ${application.id} 不属于岗位 ${job.id}。` }
    if (application.resumeVersionId && application.resumeVersionId !== version.id) {
      return { ok: false, error: `申请 ${application.id} 已绑定版本 ${application.resumeVersionId}，与所选 ${version.id} 不一致。` }
    }
  }

  const contactAuthorized = input.contactAuthorized ?? state.exportContactAuthorized ?? false
  // 准备单里嵌套了完整字段导出；字段必须来自已验证绑定的冻结快照，不能混入当前主档。
  // 统一在生成时按当前授权脱敏，避免 evidenceRef/正文夹带联系方式。
  const fields = buildFieldsExport(state, { excludeDemo: !input.includeDemo, contactAuthorized }, version)
  const prep: ApplicationPrep = sanitizeExportPayload({
    schema: PREP_SCHEMA,
    exportedAt: input.now ?? new Date().toISOString(),
    job: {
      id: job.id, company: job.company, title: job.title, region: job.region,
      sourceUrl: job.sourceUrl, source: job.source ?? '', sourceLabel: job.sourceLabel ?? sourceLabel(job.source ?? ''),
      verified: job.verified, isDemo: job.isDemo === true,
    },
    resumeVersion: {
      id: version.id, name: version.name, jobId: version.jobId, lang: version.lang,
      confirmedAt: version.confirmedAt, factCount: version.contentSnapshot.length,
      reviewedCount: version.reviewedContent?.length ?? 0, isDemo: version.isDemo === true,
    },
    application: application
      ? { id: application.id, submissionState: application.submissionState, progressStage: application.progressStage }
      : null,
    fields,
    steps: [
      {
        level: 'L1',
        label: '官方入口 · 本人提交',
        available: isHttpUrl(job.sourceUrl),
        note: isHttpUrl(job.sourceUrl)
          ? '打开来源链接，由本人登录并核对岗位是否仍有效；本应用不代替你登录或提交。'
          : '来源未提供可核验链接；请先补充官方岗位链接，不要凭样例链接投递。',
      },
      {
        level: 'L2',
        label: '材料准备 · 辅助填写 · 本人确认',
        available: true,
        note: '本页生成结构化准备单；可用于人工核对预填。预填不等于提交，提交前必须人工检查。',
      },
      {
        level: 'L3',
        label: '平台允许的自动提交',
        available: false,
        note: '暂未开放：需要目标平台明确许可并取得官方回执，不会绕过验证码或平台限制。',
      },
    ],
    submitted: false,
    officialReceipt: false,
    containsDemoData: fields.containsDemoData || job.isDemo === true || version.isDemo === true || application?.isDemo === true,
    constraints: [
      '投递准备不等于已投递；没有来源方回执不标记已确认。',
      '不登录你的招聘账号、不绕过验证码或平台反自动化限制。',
      '项目经历不会填进实习经历；未知个人信息保持空白并向你询问。',
      '简历版本必须绑定当前岗位且已冻结；母版与其他岗位版本不能作为附件。',
      '示例内容仅用于体验，不用于真实企业投递。',
    ],
  }, { contactAuthorized })
  return { ok: true, prep, job, version, application }
}
