// 历史投递准备单必须使用绑定版本的冻结快照；联系方式仍只取当前主档授权。
import { beforeEach, describe, expect, it } from 'vitest'
import {
  addFact, addJob, confirmFact, createApplication, createVersion, declareNone,
  reviseFact, setContactExportAuth, updatePerson,
} from '../src/core/actions'
import { buildApplicationPrep } from '../src/core/applicationPrep'
import { buildFieldsExport } from '../src/core/exportFields'
import { emptyState } from '../src/core/seed'
import { getState, setState } from '../src/core/store'
import type { ResumeVersion } from '../src/core/types'

const OLD_EMAIL = 'old@example.invalid'
const OLD_PHONE = '13800000000'
const NEW_EMAIL = 'new@example.invalid'
const NEW_PHONE = '13900000000'

function jobInput(id: string, title: string) {
  return {
    id, company: '示例公司（虚构）', title, region: '远程',
    jdOriginal: '负责示例项目开发与维护。', sourceUrl: '', verified: false,
  }
}

function factInput(title: string, text: string, evidenceRef = `来源：${title}`) {
  return { type: 'INTERNSHIP' as const, title, org: '示例机构（虚构）', dateRange: '2026.01–2026.06', text, evidenceRef }
}

function requireVersion(value: ResumeVersion | { error: string }): ResumeVersion {
  if ('error' in value) throw new Error(value.error)
  return value
}

function setup() {
  setState(() => emptyState())
  updatePerson({
    name: '示例用户', school: '示例大学', degree: '学士', expectedGraduation: '2027-06',
    jobIntention: '示例工程师', email: OLD_EMAIL, phone: OLD_PHONE,
  })
  const job = addJob(jobInput('JOB-HISTORY', '示例工程师'))
  const otherJob = addJob(jobInput('JOB-OTHER', '其他岗位'))
  const first = addFact(factInput('冻结事实一', '冻结正文一'))
  const second = addFact(factInput('冻结事实二', '冻结正文二'))
  expect(confirmFact(first.id)).toBe('CONFIRMED')
  expect(confirmFact(second.id)).toBe('CONFIRMED')
  // 使用与主档插入顺序不同的冻结顺序。
  const version = requireVersion(createVersion({
    name: '历史岗位版本', jobId: job.id, lang: 'zh', factIds: [second.id, first.id],
  }))
  const application = createApplication(job.id, version.id)
  return { job, otherJob, first, second, version, application }
}

function prepOf(jobId: string, versionId: string, applicationId?: string) {
  const result = buildApplicationPrep(getState(), {
    jobId, resumeVersionId: versionId, applicationId, includeDemo: false, now: '2026-11-30T00:00:00Z',
  })
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error(result.error)
  return result.prep
}

function frozenView(fields: ReturnType<typeof buildFieldsExport>['fields']) {
  return fields.map(({ factId, revision, type, typeLabel, title, org, dateRange, value }) => ({
    factId, revision, type, typeLabel, title, org, dateRange, value,
  }))
}

beforeEach(() => setState(() => emptyState()))

describe('历史投递准备单冻结字段', () => {
  it('主档新增、修订、归档事实后仍保持旧快照、顺序与 fieldStates 口径', () => {
    const { job, first, second, version, application } = setup()
    const before = prepOf(job.id, version.id, application.id)
    const snapshotBefore = structuredClone(version.contentSnapshot)
    const oldConfirmedAt = getState().facts.find(f => f.id === first.id)!.confirmedAt

    const added = addFact(factInput('冻结后新增', '不应进入历史准备单'))
    expect(confirmFact(added.id)).toBe('CONFIRMED')
    reviseFact(first.id, { title: '主档新标题', type: 'PROJECT', text: '主档新正文不得替代快照' })
    expect(confirmFact(first.id)).toBe('CONFIRMED')
    setState(s => ({
      ...s,
      facts: s.facts.map(f => f.id === first.id
        ? { ...f, evidenceRef: '主档新证据不得替代旧修订元数据' }
        : f.id === second.id ? { ...f, archivedAt: '2026-11-30T00:00:00Z', archiveReason: 'USER' as const } : f),
    }))
    declareNone('OTHER')

    const after = prepOf(job.id, version.id, application.id)
    expect(after.fields.fields.map(f => f.factId)).toEqual([second.id, first.id])
    expect(frozenView(after.fields.fields)).toEqual(frozenView(before.fields.fields))
    expect(after.fields.fields.some(f => f.factId === added.id)).toBe(false)
    expect(after.fields.fields.find(f => f.factId === first.id)).toMatchObject({
      revision: 1, title: '冻结事实一', type: 'INTERNSHIP', value: '冻结正文一',
      evidenceRef: '', confirmedAt: undefined, isDemo: false,
    })
    expect(oldConfirmedAt).toBeTruthy()
    expect(after.fields.fields.find(f => f.factId === first.id)!.confirmedAt).not.toBe(oldConfirmedAt)
    // 未发生修订的归档事实仍精确匹配同一修订，已有元数据可继续使用。
    expect(after.fields.fields.find(f => f.factId === second.id)!.evidenceRef).toBe('来源：冻结事实二')
    expect(after.fields.fieldStates.find(s => s.category === '实习经历')!.availability).toBe('AVAILABLE')
    expect(after.fields.fieldStates.find(s => s.category === '项目经历')!.availability).toBe('NOT_PROVIDED')
    expect(after.fields.fieldStates.find(s => s.category === '其他')!.availability).toBe('NONE_DECLARED')
    expect(after.fields.noneDeclarations).toEqual(['OTHER'])
    expect(getState().versions.find(v => v.id === version.id)!.contentSnapshot).toEqual(snapshotBefore)
  })

  it('reviewedContent 仅按同 factId+revision 覆盖快照正文，不使用主档新正文', () => {
    const { job, first, version } = setup()
    const reviewedText = '审核后的冻结表达'
    const withReview = requireVersion(createVersion({
      name: '审核版本', jobId: job.id, lang: 'zh', factIds: [first.id],
      reviewed: [{
        factId: first.id, revision: first.revision, originalText: first.text,
        finalText: reviewedText, changeReason: '表达更清晰', decision: 'EDITED',
      }],
    }))
    reviseFact(first.id, { text: '主档修订后的新正文' })
    expect(confirmFact(first.id)).toBe('CONFIRMED')

    const prep = prepOf(job.id, withReview.id)
    expect(prep.fields.fields).toHaveLength(1)
    expect(prep.fields.fields[0]).toMatchObject({
      factId: first.id, revision: 1, value: reviewedText, evidenceRef: '', confirmedAt: undefined,
    })
    expect(prep.fields.fields[0].value).not.toBe(first.text)
    expect(prep.fields.fields[0].value).not.toBe('主档修订后的新正文')
    expect(getState().versions.find(v => v.id === withReview.id)!.contentSnapshot[0].text).toBe(first.text)

    // 错误修订与 REJECTED 的同 ID 审核不能覆盖正确修订；只构造副本，不改历史版本。
    const mixedReview = {
      ...withReview,
      reviewedContent: [
        { factId: first.id, revision: 2, originalText: '主档修订后的新正文', finalText: '错误修订正文', changeReason: '', decision: 'ACCEPTED' as const },
        { factId: first.id, revision: 1, originalText: first.text, finalText: '已拒绝正文', changeReason: '', decision: 'REJECTED' as const },
        ...(withReview.reviewedContent ?? []),
      ],
    }
    expect(buildFieldsExport(getState(), {}, mixedReview).fields[0].value).toBe(reviewedText)
    expect(version.contentSnapshot).toHaveLength(2)
  })

  it('快照事实被移出主档时元数据保持安全空值', () => {
    const { job, first, version } = setup()
    setState(s => ({ ...s, facts: s.facts.filter(f => f.id !== first.id) }))
    const prep = prepOf(job.id, version.id)
    const field = prep.fields.fields.find(f => f.factId === first.id)!
    expect(field).toMatchObject({ factId: first.id, revision: 1, value: first.text, evidenceRef: '', confirmedAt: undefined, isDemo: false })
  })
})

describe('历史投递准备单当前联系方式与版本边界', () => {
  it('授权时使用当前联系方式而非 personSnapshot，撤权后重建无 email/phone', () => {
    const { job, version } = setup()
    updatePerson({ email: NEW_EMAIL, phone: NEW_PHONE, name: '当前姓名', school: '当前大学' })
    setContactExportAuth(true)

    const authorized = prepOf(job.id, version.id)
    expect(authorized.fields.person).toMatchObject({
      name: '当前姓名', school: '当前大学', email: NEW_EMAIL, phone: NEW_PHONE, contactAuthorized: true,
    })
    expect(authorized.fields.person.email).not.toBe(OLD_EMAIL)
    expect(version.personSnapshot?.email).toBe(OLD_EMAIL)

    setContactExportAuth(false)
    const revoked = prepOf(job.id, version.id)
    expect(revoked.fields.person.contactAuthorized).toBe(false)
    expect(revoked.fields.person).not.toHaveProperty('email')
    expect(revoked.fields.person).not.toHaveProperty('phone')
    const json = JSON.stringify(revoked)
    expect(json).not.toContain(OLD_EMAIL)
    expect(json).not.toContain(OLD_PHONE)
    expect(json).not.toContain(NEW_EMAIL)
    expect(json).not.toContain(NEW_PHONE)
  })

  it('母版与其他岗位版本仍拒绝生成准备单和绑定申请', () => {
    const { job, otherJob, first } = setup()
    const master = requireVersion(createVersion({ name: '母版', jobId: null, lang: 'zh', factIds: [first.id] }))
    const otherVersion = requireVersion(createVersion({ name: '其他岗位版本', jobId: otherJob.id, lang: 'zh', factIds: [first.id] }))

    const masterPrep = buildApplicationPrep(getState(), { jobId: job.id, resumeVersionId: master.id, includeDemo: false })
    expect(masterPrep.ok).toBe(false)
    if (!masterPrep.ok) expect(masterPrep.error).toContain('母版')

    const crossPrep = buildApplicationPrep(getState(), { jobId: job.id, resumeVersionId: otherVersion.id, includeDemo: false })
    expect(crossPrep.ok).toBe(false)
    if (!crossPrep.ok) expect(crossPrep.error).toContain('不能用于岗位')

    expect(() => createApplication(job.id, master.id)).toThrow('母版或其他岗位版本')
    expect(() => createApplication(job.id, otherVersion.id)).toThrow('母版或其他岗位版本')
  })
})
