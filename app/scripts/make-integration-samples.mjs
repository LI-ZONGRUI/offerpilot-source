// 用真实核心代码生成 docs/integration/samples/*.json，保证样例与接口实现一致。全部虚构数据。
import { build } from 'esbuild'
import { writeFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, '../docs/integration/samples')
mkdirSync(outDir, { recursive: true })

const entry = `
import { buildSeed } from './src/core/seed'
import { buildFieldsExport } from './src/core/exportFields'
import { buildEvent, parseNotice, rescheduleEvent } from './src/core/notice'
import { mapFactsToForm } from './src/core/mapping'
const s = buildSeed()
const fields = buildFieldsExport(s, { contactAuthorized: true })
const job = s.jobs[0]
const version = s.versions[1]
const application = s.applications[0]
const d1 = parseNotice('面试 2026-11-26 15:00 HKT 通知编号 N-100 Message-ID: <m-100@example.invalid>（虚构）')
let ev = buildEvent(d1.draft, 'A1', 'Agent 开发工程师 · 面试')
const d2 = parseNotice('面试改期至 2026-11-27 15:00 HKT 通知编号 N-100 Message-ID: <m-101@example.invalid>（虚构）')
ev = rescheduleEvent(ev, d2.draft)
const mapping = mapFactsToForm(s.facts, { sections: [{ id: 'intern', label: '实习经历', accepts: ['INTERNSHIP'] }] })
export default { fields, job, version, application, event: ev, mapping }
`
const result = await build({
  stdin: { contents: entry, resolveDir: root, loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'node',
})
const mod = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'))
const { fields, job, version, application, event, mapping } = mod.default

const files = {
  'application-fields.json': fields,
  'job-input.json': job,
  'resume-version.json': version,
  'application.json': application,
  'recruitment-event-multi-source.json': event,
  'field-mapping-map03.json': mapping,
}
for (const [name, data] of Object.entries(files)) {
  writeFileSync(resolve(outDir, name), JSON.stringify(data, null, 2) + '\n')
  console.log('written', name)
}