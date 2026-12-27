// Explicit macOS smoke. Uses an ephemeral key, incognito WebKit, synthetic prior app,
// and a temporary HOME for every launched process. Never launches Mole operations.
import { spawn, spawnSync } from 'node:child_process'
import { createPrivateKey, generateKeyPairSync, randomUUID } from 'node:crypto'
import { cp, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { toolchainEnv } from './tauri.mjs'
import { signRelease } from './sign-update.mjs'

const project = resolve(import.meta.dirname,'..')
const version = JSON.parse(await readFile(join(project,'package.json'),'utf8')).version
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Apple Silicon native smoke required')
const originalApp = join(project,'src-tauri/target/release/bundle/macos/MooMole.app')
const base = await realpath(await mkdtemp(join(tmpdir(),'moomole-native-smoke-')))
const env = toolchainEnv()
const fromRoot = (name) => join(project,name)
const run = (command,args,options={}) => {
  const result=spawnSync(command,args,{encoding:'utf8',...options})
  if(result.status!==0)throw Error(`${command} failed: ${String(result.stderr).slice(-1500)}`)
  return result.stdout?.trim() ?? ''
}
const exists = async (path) => stat(path).then(()=>true,()=>false)
const plist = (app,key) => run('/usr/libexec/PlistBuddy',['-c',`Print :${key}`,join(app,'Contents/Info.plist')])
const signApp = (app) => {
  run('/usr/bin/codesign',['--force','--deep','--sign','-','--timestamp=none',app])
  run('/usr/bin/codesign',['--verify','--deep','--strict',app])
}
const syntheticApp=async (target,v)=>{
  const mac=join(target,'Contents/MacOS')
  await mkdir(mac,{recursive:true})
  run('/usr/bin/clang',['-x','c','-o',join(mac,'moomole'),'-'],{input:'int main(void){return 0;}\n'})
  await writeFile(join(target,'Contents/Info.plist'),`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>io.github.rememberber.moomole</string><key>CFBundleExecutable</key><string>moomole</string><key>CFBundleShortVersionString</key><string>${v}</string><key>CFBundleVersion</key><string>${v}</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleName</key><string>MooMole</string><key>LSUIElement</key><true/></dict></plist>`)
  signApp(target)
}
const waitReceipt=async (stage,name,token,timeout=120000)=>{
  const end=Date.now()+timeout
  while(Date.now()<end){
    const received=await readFile(join(stage,name),'utf8').catch(()=>null)
    if(received===token)return
    if(name==='completed' && received)throw Error(`Unexpected completion: ${received}; ${await readFile(join(stage,'result.txt'),'utf8').catch(()=>'-')}`)
    await sleep(200)
  }
  throw Error(`Missing ${name}: ${await readFile(join(stage,'result.txt'),'utf8').catch(()=>'-')}`)
}
let successful=false
try {
  // Build only the Rust executable of an isolated variant, using the existing compiled dependency cache.
  assert.equal(plist(originalApp,'CFBundleShortVersionString'),version)
  const { privateKey,publicKey }=generateKeyPairSync('ed25519')
  const pub=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex')
  const fixtureSource=join(base,'fixture-source')
  const rust=join(fixtureSource,'src-tauri')
  await mkdir(rust,{recursive:true})
  for(const name of ['Cargo.toml','Cargo.lock','build.rs','src','icons','capabilities','resources','tauri.conf.json']){
    await cp(fromRoot('src-tauri/'+name),join(rust,name),{recursive:true,dereference:true})
  }
  await cp(fromRoot('dist'),join(fixtureSource,'dist'),{recursive:true})
  await writeFile(join(rust,'src/update-public-key.hex'),pub+'\n')
  const cfg=JSON.parse(await readFile(join(rust,'tauri.conf.json'),'utf8'))
  cfg.app.windows.forEach(w=>{w.incognito=true})
  await writeFile(join(rust,'tauri.conf.json'),JSON.stringify(cfg,null,2))
  run('cargo',['build','--release','--locked','--features','tauri/custom-protocol','--manifest-path',join(rust,'Cargo.toml')],{
    env:{...env,CARGO_TARGET_DIR:fromRoot('src-tauri/target')},stdio:'inherit',
  })
  const binary=join(project,'src-tauri/target/release/moomole')
  const content=join(base,'new-content')
  await mkdir(content)
  const actual=join(content,'MooMole.app')
  run('/usr/bin/ditto',[originalApp,actual])
  await copyFile(binary,join(actual,'Contents/MacOS/moomole'))
  await chmod(join(actual,'Contents/MacOS/moomole'),0o755)
  signApp(actual)
  const helper=join(actual,'Contents/MacOS/moomole')
  for(const mode of ['success','failure']){
    const test=join(base,mode)
    const home=join(test,'home')
    await mkdir(home,{recursive:true,mode:0o700})
    await writeFile(join(home,'mole-data-fixture.txt'),'preserve')
    const target=join(test,'MooMole.app')
    await syntheticApp(target,'0.4.0')
    const images=join(test,'images')
    await mkdir(images)
    let contentDir=content
    if(mode==='failure'){
      contentDir=join(test,'failure-content')
      await mkdir(contentDir)
      await syntheticApp(join(contentDir,'MooMole.app'),version)
    }
    const dmg=join(images,`MooMole-${version}-mac-arm64.dmg`)
    run('/usr/bin/hdiutil',['create','-srcfolder',contentDir,'-volname','MooMole Smoke','-fs','HFS+','-format','UDZO',dmg])
    await writeFile(join(images,`MooMole-${version}-mac-x64.dmg`),'unused other-platform test fixture')
    await signRelease(images,version,'a'.repeat(40),'native smoke only',createPrivateKey(privateKey.export({format:'pem',type:'pkcs8'})),pub)
    const token=randomUUID(),stage=join(test,'.moomole-restart-update-'+token)
    await mkdir(stage,{mode:0o700})
    const parent=spawn('/bin/sleep',['120'],{stdio:'ignore'})
    let child
    try{
      for(const [src,dst] of [[dmg,'update.dmg'],[join(images,'restart-update.json'),'manifest.json'],[join(images,'restart-update.json.sig'),'manifest.sig'],[helper,'helper']])
        await copyFile(src,join(stage,dst))
      await chmod(join(stage,'helper'),0o755)
      await writeFile(join(stage,'plan.json'),JSON.stringify({stage,target,home,old_version:'0.4.0',new_version:version,token,parent:parent.pid}),{mode:0o600})
      child=spawn(join(stage,'helper'),['--moomole-restart-helper',stage],{env:{...process.env,HOME:home,CFFIXED_USER_HOME:home},stdio:'ignore'})
      await waitReceipt(stage,'started',token)
      assert.equal(plist(target,'CFBundleShortVersionString'),'0.4.0')
      assert.equal(await exists(join(stage,'previous.app')),false)
      // Exit only our synthetic sleep process; real apps and Mole sessions are not touched.
      parent.kill('SIGTERM')
      await waitReceipt(stage,'completed',`${mode==='success'?'success':'failed'}:${token}`)
      if(mode==='success'){
        assert.equal(plist(target,'CFBundleShortVersionString'),version)
        assert.equal(plist(join(stage,'previous.app'),'CFBundleShortVersionString'),'0.4.0')
        assert.equal(await readFile(join(stage,'ready'),'utf8'),token)
        run('/usr/bin/codesign',['--verify','--deep','--strict',target])
      }else{
        assert.equal(plist(target,'CFBundleShortVersionString'),'0.4.0')
        assert.equal(plist(join(stage,'failed-new.app'),'CFBundleShortVersionString'),version)
      }
      assert.equal(await readFile(join(home,'mole-data-fixture.txt'),'utf8'),'preserve')
      console.log('MOO MOLE NATIVE',mode==='success'?'RESTART READY':'ROLLBACK RESTORED','OK')
    } finally {
      if(parent.exitCode===null && parent.signalCode===null)parent.kill('SIGTERM')
      const raw=await readFile(join(stage,'boot-pid'),'utf8').catch(()=>null)
      if(raw && /^\d+$/.test(raw)){
        const pid=Number(raw)
        const result=spawnSync('/bin/ps',['-p',String(pid),'-o','command='],{encoding:'utf8'})
        // Match exact isolated executable path before closing a test app. Never kill a real installed app.
        if(result.stdout?.trim().startsWith(join(target,'Contents/MacOS/moomole'))){
          try{process.kill(pid,'SIGTERM')}catch{}
          for(let i=0;i<20;i++){
            await sleep(250)
            if(!spawnSync('/bin/ps',['-p',String(pid),'-o','command='],{encoding:'utf8'}).stdout?.trim().startsWith(join(target,'Contents/MacOS/moomole')))break
          }
          if(spawnSync('/bin/ps',['-p',String(pid),'-o','command='],{encoding:'utf8'}).stdout?.trim().startsWith(join(target,'Contents/MacOS/moomole')))throw Error('Test app still running; fixture retained')
        }
      }
    }
  }
  successful=true
} finally {
  // Restore the actual production binary: a test-key executable must never remain in the normal build output.
  try {
    run('cargo',['build','--release','--locked','--features','tauri/custom-protocol','--manifest-path',fromRoot('src-tauri/Cargo.toml')],{env,stdio:'inherit'})
  } catch (error) {
    await copyFile(join(originalApp,'Contents/MacOS/moomole'),fromRoot('src-tauri/target/release/moomole'))
    throw error
  } finally {
    if(successful)await rm(base,{recursive:true,force:true})
    else console.error('Isolated smoke fixture retained at',base)
  }
}
