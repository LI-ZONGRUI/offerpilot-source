// 07E 复审后批次 D：Agent 意图识别的误拒/漏拒与多岗位澄清。
import { describe, it, expect } from 'vitest'
import { buildSeed } from '../src/core/seed'
import { planLocally } from '../src/core/agentPlanner'
import { AGENT_TOOLS } from '../src/core/agentTools'

describe('D1 Agent 意图识别', () => {
  it('否定句不误判为破坏性请求', () => {
    const plan = planLocally('不要删除日程，只看面试', buildSeed())
    expect(plan.intent).not.toBe('REFUSED_UNSAFE')
    expect(plan.steps[0]?.tool).toBe('list_upcoming_events')
  })

  it('明确的真实写操作被拒绝', () => {
    for (const text of ['代我投递', '提交申请', '帮我删除所有日程']) {
      const plan = planLocally(text, buildSeed())
      expect(plan.intent).toBe('REFUSED_UNSAFE')
      expect(plan.steps).toHaveLength(0)
      expect(plan.refused).toContain('不能')
    }
  })

  it('多岗位查询无法唯一确定时返回 CLARIFY_JOB', () => {
    for (const text of ['示例智能科技和样例咨询的申请进度', '查看 Agent 开发工程师和商业分析师的面试']) {
      const plan = planLocally(text, buildSeed())
      expect(plan.intent).toBe('CLARIFY_JOB')
      expect(plan.steps).toHaveLength(0)
      expect(plan.clarification).toContain('多个岗位')
    }
  })

  it('工具层仍只有只读与准备能力，无删除/覆盖/投递工具', () => {
    for (const t of AGENT_TOOLS) {
      expect(t.name).not.toMatch(/delete|remove|overwrite|submit|apply/i)
      expect(['READ', 'PREPARE', 'NAVIGATE']).toContain(t.permission)
    }
  })
})