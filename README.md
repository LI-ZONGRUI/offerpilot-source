# OfferPilot

**面向大学生的一站式求职工作台 | Job-seeking workspace for students**

[在线体验 / Live demo](https://offerpilot-g0m54ho3htz.qoder.zone/)

OfferPilot 将岗位搜索、简历事实管理、岗位匹配、定制简历、投递准备、日程跟踪及测评面试串联为一个连续的求职流程。项目采用 React + TypeScript 前端、Node.js 本地服务及 Qoder Sites Edge Functions，结合规则引擎与受控 LLM 网关。无需强制注册即可使用基础功能，个人资料默认保存在浏览器中。

## Workflow / 核心工作流

```mermaid
flowchart TD
    A[导入 PDF / DOCX 简历] --> B[解析候选事实]
    B --> C[人工确认与去重]
    C --> D[主简历事实库]
    E[岗位检索或手动导入 JD] --> F[岗位库]
    D --> G[基于事实的岗位匹配]
    F --> G
    G --> H[定制简历与审核]
    H --> I[冻结简历版本]
    I --> J[投递准备与人工核对]
    J --> K[申请记录]
    K --> L[通知解析与日程管理]
    K --> M[岗位测评与模拟面试]
    L --> N[看板 / 日历 / 下一步引导]
    M --> N
```

| 模块 | 实现 |
| --- | --- |
| 简历中心 | PDF/DOCX 导入、事实确认、去重、增量更新、版本冻结及导出 |
| 岗位搜索 | 只读检索、来源/地区/关键词筛选、稳定 ID、手动导入 |
| 岗位匹配 | 基于已确认经历与 JD 的规则匹配、能力缺口分析 |
| 投递辅助 | 官方入口、网申字段映射、版本关联及人工确认；不自动提交 |
| 投后日程 | 通知解析、判重、改期、看板、日历、ICS 导出 |
| 网申测评 | 原创固定练习、规则评分、动态测评网关 |
| 模拟面试 | 本地规则面试、反馈与复习记录、智能模式网关 |
| 全局助手 | 上下文感知、任务计划、受控业务工具与导航 |

## Architecture / 技术架构

```mermaid
flowchart LR
    UI[React 19 + TypeScript] --> CORE[业务核心与事实护栏]
    CORE --> LS[(浏览器 localStorage)]
    CORE --> JOB[岗位检索适配层]
    JOB --> JH[JobHunter HTTP 接口 / 快照 Functions]
    CORE --> GW[AI Gateway]
    GW --> GUARD[授权 / 输出校验 / 额度]
    GUARD --> DB[(平台额度数据库)]
    GUARD --> MODEL[DeepSeek API]
```

- `ProfileFact` 是简历事实的统一来源；已确认事实经过版本化管理，申请记录关联冻结的 `ResumeVersion`。
- 导入、更新及导出通过业务动作与事实校验完成，防止重复经历和跨岗位版本混用。
- 个人空间与虚构示例空间隔离。真实联系方式导出及模型出站分别受授权控制。
- 四项 AI 能力共享网关：求职助手、简历智能改写、动态测评、智能面试。网关包含服务端额度、费用预留、幂等与输出校验；真实模型默认关闭。

## Source layout / 源码结构

```text
app/
  src/            # 页面、组件、业务核心、数据模型与存储
  server/         # 本地 Node 服务、模型适配、JobHunter 只读接口
  functions/      # Edge Functions、岗位查询、AI 网关与额度控制
  tests/          # Vitest 测试源码
  scripts/        # Functions 构建、夹具与岗位快照生成脚本
  public/fonts/   # 字体许可；字体由使用者本地准备
  .env.example    # 服务端配置示例（密钥留空）
docs/integration/samples/  # 合成 JSON 接口夹具
```

## Local development / 本地运行

需要 Node.js 22.13 或更高版本（推荐 24）。

```bash
cd app
npm ci
npm run dev
```

默认前端地址为 `http://localhost:5173`。可在第二个终端运行本地 Node 服务：

```bash
cd app
cp .env.example .env
npm run server
```

本地服务监听 `127.0.0.1:8787`。没有模型密钥时不会发起付费模型调用。真实岗位来源可对接经授权的本地 JobHunter HTTP 服务（默认端口 5003），或手动导入 JD。公开源码内的 Functions 使用六条明确标记的虚构样例，保留原有查询和数据源适配实现；示例不得混入个人求职记录。若需本地验证 Functions，可安装 Deno，执行 `deno run --allow-net=127.0.0.1:8788 --sloppy-imports dev/function-local.ts`，并以 `JOB_API_PROXY=http://127.0.0.1:8788 npm run dev` 启动前端；缺少平台认证及数据库时不开放真实 AI。

### PDF 字体与测试夹具

源码包不包含字体二进制、PDF 或 DOCX 文件。请从官方 [Noto Sans SC 字体目录](https://github.com/google/fonts/tree/main/ofl/notosanssc) 取得可嵌入的 Noto Sans SC TrueType 字体，在本地保存为 `app/public/fonts/NotoSansSC.ttf`。字体许可见对应 OFL 文档。安装依赖及准备字体后生成测试夹具：

```bash
cd app
node scripts/make-fixtures.mjs
npm test
npm run build
```

该脚本只生成虚构简历文件；不读取私人简历。测试 JSON 夹具已随源码提供。

## Security / 安全边界

- `AI_API_KEY` 为服务端环境变量名称，并非随包提供的密钥。不要在前端、Git、截图、日志或 README 中写入真实值。
- 保持 `AI_REAL_CALLS_ENABLED=false`，直到配置可信身份、服务端数据库、当前模型价格、预算和独立出站授权。不要将平台身份解析器直接用作公共网络的独立身份认证服务。
- 线上演示为既有参赛部署，包含 120 条历史岗位快照（非实时招聘）；公开源码副本不含这些招聘数据、实际 JD 或历史 Git 对象。已有公网演示的真实模型调用未开放。
- 公开源码副本移除了内部部署配置、私人材料和真实数据，只提供虚构夹具。正式作品此前记录 498/498 项自动化测试通过；此数量为原交付版本记录，不是对本源码副本重新执行测试所得的结果。

## Contributions and licensing / 贡献与许可

本项目为团队协作成果。本源码副本不公布成员姓名、账户或联系方式。根据原项目集成记录，CareerPilot 相关功能为行为与算法重实现，未直接复制上游源码；JobHunter 通过只读 HTTP 接口集成，原项目记录其采用 MIT 许可；非商业许可的 Get Jobs 上游源码未复制到本项目。依赖许可随各依赖适用，字体适用 SIL OFL。未擅自为团队项目添加新的开源许可证；公开发布前应确认团队对源码发布的授权。公开可见不等于授予任意复制或商业使用许可。
