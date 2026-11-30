import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (process.argv.includes('--private')) {
  throw new Error('Private deployment configuration is not included in this source distribution.')
}
const outputDir = resolve(root, '.functions-dist')
const runtimeFile = resolve(outputDir, 'runtime.mjs')
const entryFile = resolve(outputDir, 'index.ts')

await rm(outputDir, { recursive: true, force: true })
await mkdir(outputDir, { recursive: true })
await build({
  entryPoints: [resolve(root, 'functions/index.ts')],
  outfile: runtimeFile,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  charset: 'utf8',
  legalComments: 'none',
  sourcemap: false,
  external: ['./_qoder/backend.mjs'],
})
const code = await readFile(runtimeFile, 'utf8')
if (/from\s+['"](?:\.\.\/)/.test(code)) throw new Error('Function bundle still imports outside its deployment directory.')
if (Buffer.byteLength(code) > 50 * 1024 * 1024) throw new Error('Function bundle exceeds the 50 MiB deployment limit.')
await writeFile(entryFile, "import './runtime.mjs'\n")
console.log(`Function bundle ready: ${entryFile} (${Buffer.byteLength(code)} bytes runtime)`)
