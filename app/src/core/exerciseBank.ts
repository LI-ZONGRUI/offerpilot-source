// 原创模拟练习题库：非企业官方测评真题，供本地确定性练习与错题复盘。
export type ExerciseTrack = 'agent' | 'ba'

export interface ExerciseQuestion {
  id: string
  track: ExerciseTrack
  tag: string
  prompt: string
  options: readonly string[]
  answerIndex: number
  explanation: string
}

export const EXERCISE_TRACKS: { key: ExerciseTrack; label: string; focus: string; tags: string[] }[] = [
  { key: 'agent', label: 'Agent 开发工程师', focus: 'Python、LLM、RAG、Agent 基础', tags: ['Python', 'LLM', 'RAG', 'Agent 基础'] },
  { key: 'ba', label: 'Business Analyst', focus: 'SQL、数据分析、统计、业务分析', tags: ['SQL', '数据分析', '统计', '业务分析'] },
]

export const EXERCISE_BANK: ExerciseQuestion[] = [
  {
    id: 'AGT-PY-01', track: 'agent', tag: 'Python',
    prompt: '在 Python 中，哪种写法可以避免函数默认参数在多次调用之间共享同一个可变列表？',
    options: [
      'def collect(items=[]): ...',
      'def collect(items=None): items = [] if items is None else items',
      'def collect(*items): ...',
      'def collect(items=list): ...',
    ],
    answerIndex: 1,
    explanation: '默认参数在函数定义时只求值一次，可变默认值会被所有调用共享。用 None 占位并在函数体内创建新列表是常见写法。',
  },
  {
    id: 'AGT-PY-02', track: 'agent', tag: 'Python',
    prompt: '表达式 [x * x for x in range(4)] 的结果是什么？',
    options: ['[0, 1, 4, 9]', '[1, 4, 9, 16]', '[0, 2, 4, 6]', '一个生成器对象'],
    answerIndex: 0,
    explanation: 'range(4) 产生 0、1、2、3；列表推导逐个求平方，得到 [0, 1, 4, 9]。方括号表示立即生成列表，不是生成器。',
  },
  {
    id: 'AGT-LLM-01', track: 'agent', tag: 'LLM',
    prompt: '调用大语言模型时把 temperature 从 0.9 调到 0.1，通常会怎样？',
    options: ['输出更随机', '输出更稳定、重复性更高', '上下文窗口自动变大', '幻觉被完全消除'],
    answerIndex: 1,
    explanation: '较低 temperature 会收窄采样分布，使输出更确定、更可复现；它不能扩大上下文窗口，也不能保证消除幻觉。',
  },
  {
    id: 'AGT-RAG-01', track: 'agent', tag: 'RAG',
    prompt: 'RAG 检索阶段把 top-k 从 3 调大到 30，最直接的风险是什么？',
    options: [
      '向量维度自动变高',
      '更多不相关片段进入上下文，干扰生成并增加成本',
      '知识库会自动更新',
      '模型权重被改写',
    ],
    answerIndex: 1,
    explanation: 'top-k 增大能提高召回机会，但也会引入噪声、稀释关键证据并增加 token 成本。检索质量需要结合相关性评估，而不是只追求数量。',
  },
  {
    id: 'AGT-RAG-02', track: 'agent', tag: 'RAG',
    prompt: '切分 RAG 文档时设置 chunk overlap 的主要目的是什么？',
    options: ['加密文档内容', '让跨切分边界的语义保持连续', '降低 embedding 维度', '保证答案绝对正确'],
    answerIndex: 1,
    explanation: '重叠片段可以避免一句话或一个论证被硬切断，让相邻块共享上下文；它不能保证答案正确，也不改变向量维度。',
  },
  {
    id: 'AGT-AGT-01', track: 'agent', tag: 'Agent 基础',
    prompt: 'Agent 准备调用一个会向外部系统提交数据的工具时，哪种设计更符合安全原则？',
    options: [
      '由模型自行决定并直接提交',
      '默认只读，外部写入前要求用户明确确认',
      '把密钥直接写进提示词',
      '失败后无限重试直到成功',
    ],
    answerIndex: 1,
    explanation: '外部写入属于有副作用的高风险动作，应默认拦截并由用户显式确认；密钥不应进入提示词，失败也不应无界重试。',
  },
  {
    id: 'BA-SQL-01', track: 'ba', tag: 'SQL',
    prompt: '在 SQL 中，筛选聚合后的分组结果（例如订单总额大于 1000 的客户）应使用哪个子句？',
    options: ['WHERE', 'HAVING', 'ORDER BY', 'LIMIT'],
    answerIndex: 1,
    explanation: 'WHERE 在分组前过滤行，不能直接引用聚合结果；HAVING 在 GROUP BY 之后过滤分组。',
  },
  {
    id: 'BA-SQL-02', track: 'ba', tag: 'SQL',
    prompt: '表 A LEFT JOIN 表 B 后，结果集的行数特征是什么？',
    options: [
      '只保留 A、B 都匹配的行',
      '至少保留 A 的全部行，B 无匹配时补 NULL',
      '只保留 B 的全部行',
      '自动对所有列去重',
    ],
    answerIndex: 1,
    explanation: 'LEFT JOIN 以左表 A 为保留侧；B 没有匹配时右表字段为 NULL。若 B 有多条匹配，A 的行会被展开成多行。',
  },
  {
    id: 'BA-DA-01', track: 'ba', tag: '数据分析',
    prompt: '要分析用户从「曝光 → 点击 → 加购 → 支付」各环节的流失，最合适的分析方法是？',
    options: ['漏斗分析', '聚类分析', '时间序列分解', '随机森林特征重要性'],
    answerIndex: 0,
    explanation: '漏斗分析按固定步骤统计进入、转化和流失，适合定位链路中的瓶颈环节；其他方法解决的是分群、趋势或预测问题。',
  },
  {
    id: 'BA-STAT-01', track: 'ba', tag: '统计',
    prompt: '假设检验中 p 值的正确含义是什么？',
    options: [
      '原假设为真的概率',
      '在原假设成立的前提下，观察到当前或更极端结果的概率',
      '备择假设为真的概率',
      '效应量的大小',
    ],
    answerIndex: 1,
    explanation: 'p 值是在原假设成立时，当前样本或更极端结果出现的概率；它不是原假设为真的概率，也不直接衡量效应大小。',
  },
  {
    id: 'BA-STAT-02', track: 'ba', tag: '统计',
    prompt: '在其他条件不变时，提高 A/B 测试的样本量通常会带来什么？',
    options: ['置信区间变窄、检验功效提高', '置信区间变宽', 'p 值一定变大', '所有偏差被消除'],
    answerIndex: 0,
    explanation: '样本量增加会降低标准误，使置信区间变窄、检验更容易识别真实差异（功效提高）；它不能消除选择偏差等系统性误差。',
  },
  {
    id: 'BA-BIZ-01', track: 'ba', tag: '业务分析',
    prompt: '某业务 GMV 上升但订单数下降，下一步最合理的分析动作是什么？',
    options: [
      '直接认定业务增长健康',
      '拆分客单价、品类、渠道与用户结构，定位结构性变化',
      '立即停止全部投放',
      '只汇报 GMV 一个指标',
    ],
    answerIndex: 1,
    explanation: 'GMV = 订单数 × 客单价，方向相反说明结构可能变化。应先拆解维度并核对口径，再判断是高价品类拉动、渠道变化还是数据问题。',
  },
]

export function questionsForTrack(track: ExerciseTrack): ExerciseQuestion[] {
  return EXERCISE_BANK.filter(q => q.track === track)
}

export function exerciseTrackLabel(track: ExerciseTrack): string {
  return EXERCISE_TRACKS.find(t => t.key === track)?.label ?? track
}
