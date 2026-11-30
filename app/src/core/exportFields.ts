// 网申字段导出构建器 v0.2：供投递模块消费的结构化字段（值/类型/来源/修订/确认状态/供给状态）。
// 红线：仅已确认事实；联系方式默认不导出（需显式授权）；未提供与明确没有区分。
import type { AppState, FactType, FieldAvailability, FrozenFact, ResumeVersion } from './types'
import { FACT_TYPE_LABEL } from './types'
import { contactSafeSummary, redactContactText } from './exportPrivacy'
import { isActiveFact } from './dedup'

export const EXPORT_SCHEMA = 'offerpilot.application-fields/v0.2'

export interface FieldsExport {
  schema: typeof EXPORT_SCHEMA
  exportedAt: string
  person: {
    name: string
    school: string
    degree: string
    expectedGraduation: string
    jobIntention: string
    email?: string
    phone?: string
    contactAuthorized: boolean
    source: string
    confirmationStatus: 'CONFIRMED' | 'PENDING'
    isDemo: boolean
  }
  fields: {
    factId: string
    revision: number
    type: FactType
    typeLabel: string
    title: string
    org: string
    dateRange: string
    value: string
    evidenceRef: string
    confirmationStatus: 'CONFIRMED'
    confirmedAt?: string
    isDemo: boolean
  }[]
  fieldStates: { category: string; types: FactType[]; availability: FieldAvailability }[]
  noneDeclarations: FactType[]
  resumeVersions: { id: string; name: string; jobId: string | null; lang: string; confirmedAt: string; hasReviewedContent: boolean; isDemo: boolean }[]
  containsDemoData: boolean
  constraints: string[]
}

const CATEGORIES: { category: string; types: FactType[] }[] = [
  { category: '教育经历', types: ['ACADEMIC'] },
  { category: '实习经历', types: ['INTERNSHIP'] },
  { category: '工作经历', types: ['EMPLOYMENT'] },
  { category: '项目经历', types: ['PROJECT'] },
  { category: '科研经历', types: ['RESEARCH'] },
  { category: '竞赛获奖', types: ['COMPETITION'] },
  { category: '技能证书', types: ['SKILL'] },
  { category: '其他', types: ['OTHER'] },
]

function availabilityFromTypes(
  availableTypes: ReadonlySet<FactType>,
  types: FactType[],
  noneDeclarations: FactType[],
  formHasField: boolean,
): FieldAvailability {
  if (!formHasField) return 'FIELD_ABSENT'
  if (types.some(type => availableTypes.has(type))) return 'AVAILABLE'
  if (types.some(type => noneDeclarations.includes(type))) return 'NONE_DECLARED'
  return 'NOT_PROVIDED'
}

export function buildFieldsExport(
  s: AppState,
  opts?: { contactAuthorized?: boolean; formCategories?: string[]; excludeDemo?: boolean },
  resumeVersion?: ResumeVersion,
): FieldsExport {
  const contactOk = opts?.contactAuthorized ?? s.exportContactAuthorized ?? false
  const excludeDemo = opts?.excludeDemo === true
  // 07C：个人模式/正式导出排除演示事实与演示版本，虚构内容不得静默进入网申资料。
  const confirmed = s.facts.filter(f => isActiveFact(f) && f.confirmationStatus === 'CONFIRMED' && (!excludeDemo || f.isDemo !== true))
  const currentFactOf = (f: FrozenFact) => s.facts.find(fact => fact.id === f.factId && fact.revision === f.revision)
  // 绑定版本时只遍历冻结快照；当前主档的新增、修订、归档不得改变准备单字段。
  const snapshotFacts = resumeVersion?.contentSnapshot.filter(f => {
    if (!excludeDemo) return true
    return resumeVersion.isDemo !== true && currentFactOf(f)?.isDemo !== true
  }) ?? []
  const versions = s.versions.filter(v => !excludeDemo || v.isDemo !== true)
  const availableTypes = new Set<FactType>(resumeVersion ? snapshotFacts.map(f => f.type) : confirmed.map(f => f.type))
  const personExcluded = excludeDemo && s.person.isDemo === true
  const personConfirmed = !personExcluded && !!(s.person.name && s.person.school)
  const containsDemoData = s.person.isDemo === true
    || s.facts.some(f => f.isDemo === true)
    || s.jobs.some(j => j.isDemo === true)
    || s.versions.some(v => v.isDemo === true)
    || s.applications.some(a => a.isDemo === true)
    || s.events.some(e => e.isDemo === true)
  return {
    schema: EXPORT_SCHEMA,
    exportedAt: new Date().toISOString(),
    person: {
      name: personExcluded ? '' : redactContactText(s.person.name),
      school: personExcluded ? '' : redactContactText(s.person.school),
      degree: personExcluded ? '' : redactContactText(s.person.degree),
      expectedGraduation: personExcluded ? '' : redactContactText(s.person.expectedGraduation),
      jobIntention: personExcluded ? '' : redactContactText(s.person.jobIntention),
      // 联系字段是唯一许可位置；未授权时整个字段不出现，正文/证据中的联系方式始终脱敏。
      ...(contactOk && !personExcluded ? { email: s.person.email, phone: s.person.phone } : {}),
      contactAuthorized: contactOk,
      source: personExcluded ? '已排除演示个人信息' : s.person.isDemo ? '演示种子（虚构）' : '用户手填（主简历页）',
      confirmationStatus: personConfirmed ? 'CONFIRMED' : 'PENDING',
      isDemo: !!s.person.isDemo,
    },
    fields: resumeVersion ? snapshotFacts.map(f => {
      const current = currentFactOf(f)
      // history 仅保存旧修订内容，不含证据、确认时间或演示身份；不能拿当前修订的元数据顶替。
      const reviewed = resumeVersion.reviewedContent?.find(r =>
        r.factId === f.factId && r.revision === f.revision && r.decision !== 'REJECTED')
      return {
        factId: f.factId, revision: f.revision, type: f.type, typeLabel: FACT_TYPE_LABEL[f.type],
        title: redactContactText(f.title), org: redactContactText(f.org), dateRange: redactContactText(f.dateRange),
        value: redactContactText(reviewed ? reviewed.finalText : f.text),
        // 元数据仅取 factId+revision 仍精确匹配的当前事实；否则留空，绝不假称确认时间。
        evidenceRef: current ? contactSafeSummary(current.evidenceRef) : '',
        confirmationStatus: 'CONFIRMED' as const, confirmedAt: current?.confirmedAt,
        isDemo: current?.isDemo === true || resumeVersion.isDemo === true,
      }
    }) : confirmed.map(f => ({
      factId: f.id, revision: f.revision, type: f.type, typeLabel: FACT_TYPE_LABEL[f.type],
      title: redactContactText(f.title), org: redactContactText(f.org), dateRange: redactContactText(f.dateRange),
      value: redactContactText(f.text),
      // 证据只给脱敏摘要，不直接转出完整来源原文。
      evidenceRef: contactSafeSummary(f.evidenceRef), confirmationStatus: 'CONFIRMED', confirmedAt: f.confirmedAt,
      isDemo: !!f.isDemo,
    })),
    // 07E：fieldStates 与 fields 同口径；绑定版本时只按冻结字段判断可用性。
    fieldStates: CATEGORIES.map(c => ({
      ...c,
      availability: availabilityFromTypes(
        availableTypes, c.types, s.noneDeclarations ?? [], opts?.formCategories ? opts.formCategories.includes(c.category) : true,
      ),
    })),
    noneDeclarations: s.noneDeclarations ?? [],
    resumeVersions: versions.map(v => ({ id: v.id, name: v.name, jobId: v.jobId, lang: v.lang, confirmedAt: v.confirmedAt, hasReviewedContent: !!v.reviewedContent?.length, isDemo: !!v.isDemo })),
    containsDemoData,
    constraints: [
      '类型不因目标字段改变；PROJECT 不得填入仅接受 INTERNSHIP/EMPLOYMENT 的区块',
      '未确认事实不在本导出中；PENDING/REJECTED 一律排除',
      '联系方式仅在 contactAuthorized=true 时导出',
      '附件必须使用对应岗位已确认 ResumeVersion（见 resumeVersions）',
      'fieldStates.availability: AVAILABLE=可用 / NOT_PROVIDED=用户尚未提供 / NONE_DECLARED=用户明确没有 / FIELD_ABSENT=表单无此字段',
      '07C：excludeDemo=true 时不含演示事实/版本与演示个人信息；containsDemoData 仅表示源数据中存在演示项',
      '07E：excludeDemo=true 时 fieldStates 同样只依据非演示事实判定 AVAILABLE',
    ],
  }
}