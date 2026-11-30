export interface SnapshotJob {
  id: string; source: string; company: string; title: string; location: string;
  salary: string; jobType: string; education: string; publishedAt: string;
  sourceUrl: string; jdOriginal: string;
}
export const jobSnapshot = {
  generatedAt: '2026-11-30T00:00:00.000Z',
  publishedThrough: '2026-11-30',
    note: '源码示例数据：所有岗位均为虚构，仅用于验证检索与筛选；不代表真实招聘。',
  jobs: [
    { id: 'sample-1', source: 'sample', company: '示例智能科技（虚构）', title: 'AI Agent 应用开发工程师（南京）', location: '江苏', salary: '12K-18K', jobType: 'graduate', education: '本科及以上', publishedAt: '2026-11-30', sourceUrl: 'https://example.invalid/jobs/sample-nanjing-agent', jdOriginal: '虚构职责：使用 Python 构建 Agent 工具调用流程，并编写自动化测试。' },
    { id: 'sample-2', source: 'sample', company: '示例数据科技（虚构）', title: '商业分析师（上海）', location: '上海', salary: '10K-16K', jobType: 'graduate', education: '本科及以上', publishedAt: '2026-11-29', sourceUrl: 'https://example.invalid/jobs/sample-shanghai-analyst', jdOriginal: '' },
    { id: 'sample-3', source: 'sample', company: '示例互联网（虚构）', title: '前端开发实习生（深圳）', location: '广东', salary: '4K-6K', jobType: 'intern', education: '本科及以上', publishedAt: '2026-11-28', sourceUrl: 'https://example.invalid/jobs/sample-shenzhen-frontend', jdOriginal: '' },
    { id: 'sample-4', source: 'sample', company: '示例智能制造（虚构）', title: '机械设计工程师（成都）', location: '四川', salary: '9K-14K', jobType: 'graduate', education: '本科及以上', publishedAt: '2026-11-27', sourceUrl: 'https://example.invalid/jobs/sample-chengdu-mechanical', jdOriginal: '' },
    { id: 'sample-5', source: 'sample', company: '示例金融科技（虚构）', title: '数据分析实习生（杭州）', location: '浙江', salary: '3K-5K', jobType: 'intern', education: '本科及以上', publishedAt: '2026-11-26', sourceUrl: 'https://example.invalid/jobs/sample-hangzhou-data', jdOriginal: '' },
    { id: 'sample-6', source: 'sample', company: '示例企业服务（虚构）', title: '产品经理（北京）', location: '北京', salary: '15K-25K', jobType: 'graduate', education: '本科及以上', publishedAt: '2026-11-25', sourceUrl: 'https://example.invalid/jobs/sample-beijing-product', jdOriginal: '' },
  ],
} as const
