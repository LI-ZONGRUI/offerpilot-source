// 最终安全修复：国际区号联系方式导出、跨岗位版本借用、失效任务复活。
// 全部使用虚构资料，不包含任何真实联系方式。
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSeed } from '../src/core/seed'
import { buildFieldsExport } from '../src/core/exportFields'
import { buildApplicationPrep } from '../src/core/applicationPrep'
import { buildVersionExport } from '../src/core/versionExport'
import {
  ExportBlockedError, contactSafeSummary, containsContact, redactContactText,
  sanitizeExportPayload, stringifySanitizedExport,
} from '../src/core/exportPrivacy'
import { exportVersionPdf } from '../src/core/pdfExport'
import { buildIcs } from '../src/core/icsExport'
import { extractFileText } from '../src/core/fileImport'
import { getPageContext, pendingActionStatus, pendingContextSignature } from '../src/core/agentExperience'
import { versionBelongsToJob, versionsForJob } from '../src/core/jobScope'
import type { AgentPendingAction } from '../src/core/agentTypes'
import type { AppState } from '../src/core/types'

const NOW = new Date('2026-11-26T00:00:00Z')
const PHONE = '+1 (415) 555-0132'
const PHONE_SHAPE = /\(?415\)?[\s).-]*555[\s-]*0132/
const EMAIL = 'hr@example.invalid'

function seeded(): AppState {
  const base = buildSeed(NOW)
  const person = { ...base.person, name: '虚构测试用户', email: EMAIL, phone: PHONE, isDemo: false }
  const facts = base.facts.map(f => f.id === 'F1'
    ? {
      ...f,
      text: `项目正文夹带 ${PHONE}，覆盖 40,000 条记录，转化率提升 93%。`,
      evidenceRef: `来源原文：联系人 ${PHONE} / ${EMAIL}。${'补充说明'.repeat(50)}`,
    }
    : f)
  const versions = base.versions.map(v => v.id === 'V1'
    ? {
      ...v,
      personSnapshot: person,
      contentSnapshot: v.contentSnapshot.map(f => f.factId === 'F1'
        ? { ...f, text: `项目正文夹带 ${PHONE}，覆盖 40,000 条记录，转化率提升 93%。` }
        : f),
    }
    : v)
  return { ...base, person, facts, versions, exportContactAuthorized: false }
}

function hits(text: string): number {
  return (text.match(PHONE_SHAPE) ?? []).length
}

describe('联系方式识别：国际区号与常见写法', () => {
  it('国际区号、空格、连字符、括号、全角均被识别并脱敏', () => {
    for (const raw of [
      PHONE,
      '+1 415-555-0132',
      '+1-415-555-0132',
      '(415) 555-0132',
      '415-555-0132',
      '＋１ ４１５ ５５５ ０１３２',
      '+852 6123 4567',
      '+86 138 0000 0000',
      '13800000000',
      '010-12345678',
    ]) {
      expect(containsContact(raw), raw).toBe(true)
      expect(containsContact(redactContactText(raw)), raw).toBe(false)
    }
  })

  it('不误删业务数字、日期、时间、比例、版本号与项目链接', () => {
    const text = '覆盖 40,000 条，增长 1,200 次，提升 93%，截止 2026-12-01 15:00，预算 1,200,000 元，版本 v2.1，链接 https://example.invalid/job/2026'
    expect(containsContact(text)).toBe(false)
    expect(redactContactText(text)).toBe(text)
  })

  it('邮箱（含全角符号）被脱敏', () => {
    expect(containsContact('ｈｒ＠example.invalid')).toBe(true)
    expect(containsContact('hr@example.invalid')).toBe(true)
  })

  it('证据摘要会截断并脱敏，不整段转出', () => {
    const summary = contactSafeSummary(`联系人 ${PHONE}。${'很长的来源说明'.repeat(60)}`)
    expect(summary).not.toMatch(PHONE_SHAPE)
    expect(summary.length).toBeLessThanOrEqual(121)
    expect(summary.endsWith('…')).toBe(true)
  })
})

describe('导出三阶段矩阵：默认 / 授权 / 撤权', () => {
  const phases = [
    { name: '默认关闭', auth: false },
    { name: '明确授权', auth: true },
    { name: '撤销后', auth: false },
  ]

  for (const phase of phases) {
    it(`网申字段、投递准备单、版本 JSON 在「${phase.name}」下的联系方式计数`, () => {
      const s = seeded()
      const fields = buildFieldsExport(s, { contactAuthorized: phase.auth })
      const fieldsJson = stringifySanitizedExport(fields, { contactAuthorized: phase.auth })
      const prep = buildApplicationPrep(s, { jobId: 'J1', resumeVersionId: 'V1', includeDemo: true, contactAuthorized: phase.auth })
      expect(prep.ok).toBe(true)
      if (!prep.ok) return
      const prepJson = stringifySanitizedExport(prep.prep, { contactAuthorized: phase.auth })
      const version = s.versions.find(v => v.id === 'V1')!
      const versionJson = stringifySanitizedExport(
        buildVersionExport(version, { contactAuthorized: phase.auth, jobId: 'J1' }),
        { contactAuthorized: phase.auth },
      )

      if (phase.auth) {
        // 联系方式只允许出现在许可的个人联系字段：三个文件各恰好一次电话。
        expect(hits(fieldsJson)).toBe(1)
        expect(fieldsJson).toContain(`"phone": "${PHONE}"`)
        expect(hits(prepJson)).toBe(1)
        expect(hits(versionJson)).toBe(1)
        expect(versionJson).toContain(`"phone": "${PHONE}"`)
        expect(versionJson).toContain(`"email": "${EMAIL}"`)
      } else {
        expect(hits(fieldsJson)).toBe(0)
        expect(hits(prepJson)).toBe(0)
        expect(hits(versionJson)).toBe(0)
        expect(fieldsJson).not.toContain(EMAIL)
        expect(prepJson).not.toContain(EMAIL)
        expect(versionJson).not.toContain(EMAIL)
      }
      // 业务数字不被误删
      for (const json of [fieldsJson, prepJson, versionJson]) {
        expect(json).toContain('40,000')
        expect(json).toContain('93%')
      }
    })
  }

  it('版本 JSON 只含白名单字段，不含内部审核建议 ID 与原始事实对象', () => {
    const s = seeded()
    const version = s.versions.find(v => v.id === 'V1')!
    const exported = buildVersionExport(version, { contactAuthorized: false, jobId: 'J1' })
    expect(exported.schema).toBe('offerpilot.resume-version/v0.3')
    const json = JSON.stringify(exported)
    expect(json).not.toContain('suggestionId')
    expect(json).not.toContain('originalText')
    expect(exported.contentSnapshot[0]).toEqual(expect.objectContaining({ factId: expect.any(String), revision: expect.any(Number) }))
  })

  it('授权后正文与证据仍不含联系方式；撤权后从已生成对象重导出也不含', () => {
    const s = seeded()
    const prepared = sanitizeExportPayload(buildFieldsExport(s, { contactAuthorized: true }), { contactAuthorized: true })
    const revoked = stringifySanitizedExport(prepared, { contactAuthorized: false })
    expect(hits(revoked)).toBe(0)
    expect(revoked).not.toContain(EMAIL)
    expect(revoked).toContain('40,000')
  })
})

const fontBytes = () => {
  const buf = readFileSync(resolve(__dirname, '../public/fonts/NotoSansSC.ttf'))
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}
const asArrayBuffer = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

describe('PDF 三阶段矩阵', () => {
  for (const phase of [
    { name: '默认关闭', auth: false, expectHits: 0 },
    { name: '明确授权', auth: true, expectHits: 1 },
    { name: '撤销后', auth: false, expectHits: 0 },
  ]) {
    it(`简历 PDF 在「${phase.name}」下正文无联系方式`, async () => {
      const s = seeded()
      const version = s.versions.find(v => v.id === 'V1')!
      const bytes = await exportVersionPdf(version, s.person, undefined, fontBytes(), {
        contactAuthorized: phase.auth, jobId: 'J1',
      })
      const extracted = await extractFileText('matrix.pdf', asArrayBuffer(bytes))
      expect(extracted.ok).toBe(true)
      if (!extracted.ok) return
      expect(hits(extracted.text)).toBe(phase.expectHits)
      expect(extracted.text).toContain('40,000')
    }, 60000)
  }

  it('跨岗位版本拒绝生成 PDF', async () => {
    const s = seeded()
    const version = s.versions.find(v => v.id === 'V1')!
    await expect(exportVersionPdf(version, s.person, undefined, fontBytes(), {
      contactAuthorized: false, jobId: 'J2',
    })).rejects.toBeInstanceOf(ExportBlockedError)
  }, 60000)
})

describe('ICS 不含联系方式', () => {
  it('事件标题或原文夹带联系方式时一律脱敏，正常事件照常导出', () => {
    const s = seeded()
    const clean = buildIcs(s.events.filter(e => e.status === 'CONFIRMED'))
    expect(hits(clean)).toBe(0)
    expect(clean).toContain('BEGIN:VEVENT')

    const base = s.events[0]
    const dirty = [{ ...base, title: `面试 ${PHONE}`, rawText: `联系人 ${PHONE}` }]
    const exported = buildIcs(dirty)
    expect(hits(exported)).toBe(0)
    expect(exported).not.toContain(EMAIL)
  })

  it('事件正文混入无法识别的裸数字区号时宁可阻止导出', () => {
    const s = seeded()
    const base = s.events[0]
    // 无分隔符 11 位国际裸号（+ 前缀只出现一次）仍应被识别脱敏，不进入 ICS。
    const exported = buildIcs([{ ...base, title: '面试 +14155550132' }])
    expect(hits(exported)).toBe(0)
  })
})

describe('跨岗位统一校验', () => {
  it('版本只属于绑定岗位', () => {
    const s = seeded()
    const v = s.versions.find(x => x.id === 'V1')!
    expect(versionBelongsToJob(v, 'J1')).toBe(true)
    expect(versionBelongsToJob(v, 'J2')).toBe(false)
    expect(versionsForJob(s.versions, 'J2').every(x => x.jobId === 'J2')).toBe(true)
  })

  it('版本 JSON 导出绑定当前岗位，不属于则拒绝', () => {
    const s = seeded()
    const v = s.versions.find(x => x.id === 'V1')!
    expect(() => buildVersionExport(v, { jobId: 'J2' })).toThrow(ExportBlockedError)
  })
})

describe('失效任务不可复活', () => {
  const pending: AgentPendingAction = {
    kind: 'RESUME_TAILORING',
    title: '为西安岗位定制简历',
    detail: '准备定制',
    route: '#/resume/tailored/J1',
    context: { jobId: 'J1' },
    acceptLabel: '继续',
  }

  it('岗位/空间变化会改变绑定签名；失效状态可被持久化且切回仍失效', () => {
    const s = seeded()
    const xi = getPageContext('#/resume/tailored/J1', s)
    const nj = getPageContext('#/resume/tailored/J2', s)
    const sigXi = pendingContextSignature(xi, 'personal')
    expect(sigXi).not.toBe(pendingContextSignature(nj, 'personal'))
    expect(sigXi).not.toBe(pendingContextSignature(xi, 'demo'))
    expect(pendingActionStatus(pending, xi, s)).toBe('ok')
    expect(pendingActionStatus(pending, nj, s)).toBe('stale')
    expect(pendingActionStatus(pending, xi, s, { invalidated: true })).toBe('stale')
  })

  it('当前页面没有岗位上下文时，岗位绑定任务也不可执行', () => {
    const s = seeded()
    const dashboard = getPageContext('#/schedule/dashboard', s)
    expect(pendingActionStatus(pending, dashboard, s)).toBe('stale')
  })
})
