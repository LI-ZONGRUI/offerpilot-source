// 字段语义映射引擎：实现 MAP-01…10 红线。纯函数，供网申资料页与测试使用。
// 总红线：类型由事实决定，不由目标字段决定；无兼容字段→询问/跳过/附件；歧义→PENDING_USER；绝不编造。
import type { ProfileFact, FormSpec, FormSection, FieldMapping, MappingIssue, FactType, FieldAvailability } from './types'
import { FACT_TYPE_LABEL } from './types'

export interface MappingResult {
  mappings: FieldMapping[]
  issues: MappingIssue[]
}

function compatible(section: FormSection, f: ProfileFact): 'DIRECT' | 'INTERN_VIA_EMPLOYMENT' | null {
  if (section.accepts.includes(f.type)) return 'DIRECT'
  // MAP-02：仅工作经历区但条目带类型下拉（全职/实习）→ 实习可入，类型下拉必须选 INTERN
  if (f.type === 'INTERNSHIP' && section.accepts.includes('EMPLOYMENT') && section.hasEmploymentTypeOption) {
    return 'INTERN_VIA_EMPLOYMENT'
  }
  return null
}

export function mapFactsToForm(facts: ProfileFact[], form: FormSpec): MappingResult {
  const confirmed = facts.filter(f => f.confirmationStatus === 'CONFIRMED')
  const mappings: FieldMapping[] = []
  const issues: MappingIssue[] = []

  if (form.attachmentOnly) {
    // MAP-05：仅附件上传。映射引擎不选文件，只声明必须绑定该岗已确认 ResumeVersion（由调用方校验）。
    issues.push({
      kind: 'ATTACHMENT_VERSION_REQUIRED', factIds: [],
      message: '表单仅接受简历附件：必须使用该岗位已确认的简历版本文件，不能用母版或未确认草稿。',
      options: ['选择该岗位已确认版本'],
    })
    return { mappings, issues }
  }

  const unplaced: ProfileFact[] = []
  for (const f of confirmed) {
    const ambiguousSections = form.sections.filter(s => s.ambiguous)
    const target = form.sections.find(s => !s.ambiguous && compatible(s, f))
    if (target) {
      const mode = compatible(target, f)!
      mappings.push({
        sourceFactId: f.id, sourceFactRevision: f.revision, sourceFactType: f.type, targetSectionId: target.id,
        employmentType: mode === 'INTERN_VIA_EMPLOYMENT' ? 'INTERN' : undefined,
        decision: 'AUTO',
        reason: mode === 'INTERN_VIA_EMPLOYMENT'
          ? '实习映射到工作经历区，类型下拉选「实习」，事实类型保持 INTERNSHIP'
          : `类型一致：${FACT_TYPE_LABEL[f.type]} → ${target.label}`,
      })
    } else if (ambiguousSections.length) {
      // MAP-10：模糊「相关经历」区 → 暂停询问，不猜测
      mappings.push({
        sourceFactId: f.id, sourceFactRevision: f.revision, sourceFactType: f.type, targetSectionId: ambiguousSections[0].id,
        decision: 'PENDING_USER',
        reason: `「${ambiguousSections[0].label}」语义不明，需用户确认归类后才能填写`,
      })
      issues.push({
        kind: 'AMBIGUOUS', factIds: [f.id], sectionId: ambiguousSections[0].id,
        message: `字段「${ambiguousSections[0].label}」无法判断接受实习还是项目，请确认「${f.title}」（${FACT_TYPE_LABEL[f.type]}）如何归类。`,
        options: ['归入该区（保留类型标签）', '跳过', '放附件'],
      })
    } else {
      unplaced.push(f)
    }
  }

  // MAP-03/04/08：无兼容字段的事实按类型分组产生用户决策，绝不冒充
  const byType = new Map<FactType, ProfileFact[]>()
  for (const f of unplaced) {
    byType.set(f.type, [...(byType.get(f.type) ?? []), f])
  }
  for (const [type, group] of byType) {
    mappings.push(...group.map(f => ({
      sourceFactId: f.id, sourceFactRevision: f.revision, sourceFactType: f.type, targetSectionId: null,
      decision: 'BLOCKED' as const,
      reason: `表单没有接受「${FACT_TYPE_LABEL[type]}」的区块，不填入任何不兼容区块`,
    })))
    issues.push({
      kind: 'NO_COMPATIBLE_SECTION', factIds: group.map(f => f.id),
      message: `没有${FACT_TYPE_LABEL[type]}经历可填入的区块（${group.map(f => f.title).join('、')}）。绝不把${FACT_TYPE_LABEL[type]}冒充其他类型。`,
      options: ['跳过', '放简历附件', '联系招聘方'],
    })
  }

  // MAP-08：必填区块无事实可满足 → 提示，不编造
  for (const s of form.sections) {
    if (!s.required) continue
    const satisfied = mappings.some(m => m.targetSectionId === s.id && m.decision === 'AUTO')
    if (!satisfied) {
      issues.push({
        kind: 'REQUIRED_UNMET', factIds: [], sectionId: s.id,
        message: `「${s.label}」为必填，但你没有可匹配的已确认经历。不编造经历凑必填。`,
        options: ['联系招聘方', '如允许用实习替代请人工确认', '暂不提交'],
      })
    }
  }

  return { mappings, issues }
}

// 字段供给状态：供网申导出区分「可用 / 尚未提供 / 明确没有 / 表单无此字段」
export function fieldAvailability(
  facts: ProfileFact[],
  types: FactType[],
  noneDeclarations: FactType[],
  formHasField: boolean,
): FieldAvailability {
  if (!formHasField) return 'FIELD_ABSENT'
  const has = facts.some(f => f.confirmationStatus === 'CONFIRMED' && types.includes(f.type))
  if (has) return 'AVAILABLE'
  if (types.some(t => noneDeclarations.includes(t))) return 'NONE_DECLARED'
  return 'NOT_PROVIDED'
}

// JD 关键词对照（本地规则，非模型）：只标注支持/缺口，不改写事实。
export function jdGapAnalysis(jd: string, facts: ProfileFact[]): { supported: string[]; gaps: string[] } {
  const confirmed = facts.filter(f => f.confirmationStatus === 'CONFIRMED')
  const corpus = confirmed.map(f => `${f.title} ${f.text}`).join(' ')
  const tokens = Array.from(new Set(
    (jd.match(/[A-Za-z][A-Za-z+#./]{1,}|[\u4e00-\u9fa5]{2,6}/g) ?? [])
      .filter(t => !/^(负责|要求|优先|工作|岗位|职位|能力|经验|熟悉|掌握|具备|本科|硕士|每周|到岗|以上|相关|以及|进行|使用|了解|良好|团队|沟通|学习|分析能力|项目|开发|应用与|应用|基础|职责|任职|方向)$/.test(t))
  ))
  const supported: string[] = []
  const gaps: string[] = []
  for (const t of tokens) {
    if (corpus.toLowerCase().includes(t.toLowerCase())) supported.push(t)
    else gaps.push(t)
  }
  return { supported: supported.slice(0, 12), gaps: gaps.slice(0, 12) }
}