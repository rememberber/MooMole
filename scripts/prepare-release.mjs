// Run the exact release-feature native tests and reuse optimized dependencies in Tauri.
// The public app itself is never launched; only a read-only DMG verification is performed.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream, existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, rmdir, stat, writeFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { toolchainEnv } from './tauri.mjs'

const root = resolve(import.meta.dirname, '..')
const config = JSON.stringify({ build: { beforeBuildCommand: null } })
const tauriConfig=JSON.parse(await readFile(join(root,'src-tauri/tauri.conf.json'),'utf8'))
const env = { ...toolchainEnv(), CARGO_INCREMENTAL: '0', MACOSX_DEPLOYMENT_TARGET: tauriConfig.bundle.macOS.minimumSystemVersion }
const run = (command, args, options = {}) => {
  const start = Date.now()
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit', ...options })
  if (result.error || result.status !== 0) throw result.error ?? Error(command + ' failed: ' + result.status)
  console.log(`[release] ${command} completed in ${((Date.now()-start)/1000).toFixed(1)}s`)
  return result.stdout?.trim()
}
const capture = (command, args) => run(command, args, { encoding: 'utf8', stdio: ['ignore','pipe','inherit'] })
const assertClean=()=>{
  const changes=capture('git',['status','--porcelain','--untracked-files=normal']).split('\n').filter(x=>x && x!=='?? .openidea/')
  if(changes.length) throw Error('Commit changes before staging a candidate')
}
const args = process.argv.slice(2)
if (args.length && (args.length !== 5 || args[0] !== '--stage')) throw Error('Usage: npm run release:package -- [--stage DIR ARCH VERSION COMMIT]')
const [,directory,arch = process.arch,version = tauriConfig.version,commit] = args
if (directory && (!['arm64','x64'].includes(arch) || !/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{40}$/.test(commit))) throw Error('Invalid candidate identity')
if (!existsSync(join(root,'src-tauri/resources/mole/mole'))) throw Error('Run npm run engine first')
if (directory) {
  if (process.arch !== arch || capture('git',['rev-parse','HEAD']) !== commit) throw Error('Wrong architecture or commit')
  const configVersion = tauriConfig.version
  if (version !== configVersion) throw Error('Wrong version')
  assertClean()
}
run('npm',['run','build'])
// cargo test and the Tauri CLI both enable the production custom protocol.
run('cargo',['test','--manifest-path','src-tauri/Cargo.toml','--locked','--release','--features','tauri/custom-protocol','--lib'],
  {env:{...env,TAURI_CONFIG:config}})
run('npm',['run','tauri','--','build','--config',config,'--','--locked'])
{
  const bundleDir=join(root,'src-tauri/target/release/bundle/dmg')
  const dmgs=(await readdir(bundleDir)).filter(name=>name.startsWith(`MooMole_${version}_`) && name.endsWith('.dmg'))
  const expected=`MooMole_${version}_${arch==='arm64'?'aarch64':'x64'}.dmg`
  // Tauri uses x64 or x86_64 depending on the platform toolchain.
  if (dmgs.length!==1 || !(dmgs[0]===expected || (arch==='x64' && dmgs[0]===`MooMole_${version}_x86_64.dmg`))) throw Error('Unexpected or stale DMG: '+dmgs.join(','))
  const dmg=join(bundleDir,dmgs[0])
  run('/usr/bin/hdiutil',['verify',dmg])
  const mount=await mkdtemp(join(tmpdir(),'moomole-release-mount-'))
  let attached=false
  try {
    run('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mount,dmg]); attached=true
    const app=join(mount,'MooMole.app')
    const plist=join(app,'Contents/Info.plist')
    const get=(key)=>capture('/usr/libexec/PlistBuddy',['-c','Print :'+key,plist])
    if(get('CFBundleIdentifier')!=='io.github.rememberber.moomole' || get('CFBundleShortVersionString')!==version) throw Error('Wrong installed application identity')
    const exe=join(app,'Contents/MacOS',get('CFBundleExecutable'))
    if(capture('/usr/bin/lipo',['-archs',exe])!==(arch==='arm64'?'arm64':'x86_64')) throw Error('Wrong Mach-O architecture')
    run('/usr/bin/codesign',['--verify','--deep','--strict',app])
    run('/bin/test',['-x',join(app,'Contents/Resources/mole/mole')])
  } finally {
    if(attached) run('/usr/bin/hdiutil',['detach',mount])
    // Never recursively remove a mount point.
    await rmdir(mount)
  }
  if (!directory) process.exit(0)
  assertClean()
  await mkdir(resolve(directory),{recursive:true})
  const fileName=`MooMole-${version}-mac-${arch}.dmg`
  const file=resolve(directory,fileName)
  await copyFile(dmg,file,constants.COPYFILE_EXCL)
  const hash=createHash('sha512')
  for await(const chunk of createReadStream(file)) hash.update(chunk)
  await writeFile(resolve(directory,`asset-${arch}.json`),JSON.stringify({
    platform:'darwin',architecture:arch,packageType:'dmg',fileName,size:(await stat(file)).size,
    sha512:hash.digest('hex'),version,commit,nativeVerified:true
  },null,2)+'\n',{flag:'wx'})
}
