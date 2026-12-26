// Fetches the pinned Mole revision and prepares src-tauri/resources/mole.
// Usage: npm run engine [-- --offline]
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { toolchainEnv } from './tauri.mjs'

const REPO = 'https://github.com/tw93/Mole.git'
const REVISION = '308bf9911179ddfa40e5df9fdc42095a18ba5cfc' // v1.65.0
const VERSION = '1.65.0'

const root = resolve(import.meta.dirname, '..')
const source = resolve(root, '.cache/mole-source')
const dest = resolve(root, 'src-tauri/resources/mole')
const offline = process.argv.includes('--offline')
const env = toolchainEnv()

function run(cmd, args, cwd = root, extra = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, stdio: 'inherit' })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`)
}

mkdirSync(source, { recursive: true })
if (!existsSync(resolve(source, '.git'))) run('git', ['init', '-q', source])
if (!offline) run('git', ['fetch', '-q', '--depth', '1', REPO, REVISION], source)
run('git', ['checkout', '-q', '--detach', REVISION], source)
run('git', ['diff', '--quiet', 'HEAD'], source)

rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
for (const name of ['mole', 'mo', 'bin', 'lib', 'LICENSE', 'TRADEMARK.md'])
  cpSync(resolve(source, name), resolve(dest, name), { recursive: true })

for (const name of ['analyze', 'status'])
  run(
    'go',
    ['build', '-mod=readonly', '-trimpath', '-o', resolve(dest, `bin/${name}-go`), `./cmd/${name}`],
    source,
    {
      GOOS: 'darwin',
      GOARCH: process.arch === 'x64' ? 'amd64' : 'arm64',
      GOTOOLCHAIN: 'local',
      ...(offline ? { GOPROXY: 'off', GOSUMDB: 'off' } : {}),
    },
  )

writeFileSync(
  resolve(dest, 'UPSTREAM.json'),
  JSON.stringify({ repository: REPO, revision: REVISION, version: VERSION, arch: process.arch }, null, 2),
)
mkdirSync(resolve(root, 'third-party'), { recursive: true })
writeFileSync(resolve(root, 'third-party/Mole-LICENSE'), readFileSync(resolve(dest, 'LICENSE')))
console.log(`Mole ${VERSION} prepared for ${process.arch}.`)
