// Fetches the pinned Mole revision and prepares src-tauri/resources/mole.
// Usage: npm run engine [-- --offline | --prepare-source-only | --source-ready]
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { toolchainEnv } from './tauri.mjs'

const REPO = 'https://github.com/tw93/Mole.git'
const REVISION = '4dd5c5a7cd04e9e3d9f1d7a4c912fc546a0b938b'
const VERSION = '1.78.0'

const root = resolve(import.meta.dirname, '..')
const source = resolve(root, '.cache/mole-source')
const dest = resolve(root, 'src-tauri/resources/mole')
const flags=process.argv.slice(2)
if(flags.length>1 || (flags.length && !['--offline','--prepare-source-only','--source-ready'].includes(flags[0]))) throw Error('Unknown engine preparation mode')
const offline = flags[0]==='--offline'
const sourceOnly = flags[0]==='--prepare-source-only'
const sourceReady = flags[0]==='--source-ready'
const env = toolchainEnv()

function run(cmd, args, cwd = root, extra = {}, capture = false) {
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, stdio: capture?['ignore','pipe','inherit']:'inherit',encoding:'utf8' })
  if (r.error || r.status !== 0) throw r.error ?? new Error(`${cmd} ${args.join(' ')} failed`)
  return capture?r.stdout.trim():undefined
}

mkdirSync(source, { recursive: true })
if (!existsSync(resolve(source, '.git'))) run('git', ['init', '-q', source])
if (!offline && !sourceReady) run('git', ['fetch', '-q', '--depth', '1', REPO, REVISION], source)
if(!sourceReady) run('git', ['checkout', '-q', '--detach', REVISION], source)
if(run('git',['rev-parse','HEAD'],source,{},true)!==REVISION) throw Error('Wrong pinned Mole source revision')
run('git', ['diff', '--quiet', 'HEAD'], source)
if(run('git',['ls-files','--others'],source,{},true)) throw Error('Unexpected untracked files in pinned Mole source')
if(!existsSync(resolve(source,'go.sum')) || !existsSync(resolve(source,'go.mod'))) throw Error('Missing pinned Go module locks')
const cliVersion = readFileSync(resolve(source, 'mole'), 'utf8').match(/^VERSION="([^"]+)"$/m)?.[1]
if (cliVersion !== VERSION) throw Error(`Expected Mole ${VERSION}, found ${cliVersion ?? 'no VERSION'} in the pinned source`)
if(sourceOnly){
  console.log(`Pinned Mole source ${REVISION} ready for Go dependency cache.`)
  process.exit(0)
}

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
