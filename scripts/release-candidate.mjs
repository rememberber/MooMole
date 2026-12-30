// Collect only an exact successful same-repository workflow candidate. No tag/publish writes.
import { spawnSync } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { digest } from './upload-release.mjs'
export const repo='rememberber/MooMole'
export function validateCandidate(run,artifacts,{runId,commit,arch,evidence=false}){
  if(!['arm64','x64'].includes(arch) || !/^[a-f0-9]{40}$/.test(commit) ||
    run.id!==runId || run.head_sha!==commit || run.status!=='completed' || run.conclusion!=='success' ||
    run.event!=='workflow_dispatch' || run.repository?.full_name!==repo || run.head_repository?.full_name!==repo ||
    run.path?.split('@')[0]!=='.github/workflows/release.yml') throw Error('Wrong or unverified candidate build')
  const matches=artifacts.filter(a=>a.name===(evidence?'moomole-evidence-':'moomole-mac-')+arch)
  if(matches.length!==1) throw Error('Missing or ambiguous architecture artifact')
  const a=matches[0]
  if(a.expired || !Number.isSafeInteger(a.id) || a.id<=0 || !Number.isSafeInteger(a.size_in_bytes) || a.size_in_bytes<=0 ||
    a.size_in_bytes>(evidence?128*1024:1024**3) || !/^sha256:[a-f0-9]{64}$/.test(a.digest??'') ||
    a.workflow_run?.id!==runId || a.workflow_run?.head_sha!==commit) throw Error('Invalid artifact provenance')
  return a
}
export function validateReceipt(r,version,commit,arch) {
  if(!/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{40}$/.test(commit) || !['arm64','x64'].includes(arch)) throw Error('Invalid receipt identity')
  const name=`MooMole-${version}-mac-${arch}.dmg`
  if(r.version!==version || r.commit!==commit || r.architecture!==arch || r.platform!=='darwin' ||
    r.packageType!=='dmg' || r.fileName!==name || r.nativeVerified!==true || !Number.isSafeInteger(r.size) ||
    r.size<=0 || r.size>1024**3 || !/^[a-f0-9]{128}$/.test(r.sha512??'')) throw Error('Unverified native candidate '+arch)
  return r
}
export async function verifyReceipt(dir,version,commit,arch) {
  const r=validateReceipt(JSON.parse(await readFile(join(dir,`asset-${arch}.json`),'utf8')),version,commit,arch)
  if((await stat(join(dir,r.fileName))).size!==r.size || await digest(join(dir,r.fileName),'sha512')!==r.sha512) throw Error('Native candidate bytes mismatch')
  return r
}
export async function collect({runIdText,arch,version,commit,output,evidence=false}){
  if(!/^\d+$/.test(runIdText??'') || !output || !/^\d+\.\d+\.\d+$/.test(version??'') ||
    !/^[a-f0-9]{40}$/.test(commit??'') || !['arm64','x64'].includes(arch)) throw Error('Usage: npm run release:collect -- RUN_ID ARCH VERSION COMMIT OUTPUT_DIR')
  const runId=Number(runIdText)
  if(!Number.isSafeInteger(runId)||runId<=0) throw Error('Wrong run ID')
  const gh=(path,stdio=['ignore','pipe','ignore'])=>{
    const r=spawnSync('gh',['api','repos/'+repo+path],{stdio,encoding:'utf8',maxBuffer:8*1024*1024})
    // Never print temporary artifact download credential URLs from gh stderr.
    if(r.error||r.status!==0)throw Error('GitHub artifact API failed')
    return r.stdout
  }
  const run=JSON.parse(gh('/actions/runs/'+runId))
  const artifacts=JSON.parse(gh('/actions/runs/'+runId+'/artifacts?per_page=100'))
  if(artifacts.total_count!==artifacts.artifacts.length) throw Error('Unexpected artifact count')
  const a=validateCandidate(run,artifacts.artifacts,{runId,commit,arch})
  const selected=evidence?validateCandidate(run,artifacts.artifacts,{runId,commit,arch,evidence:true}):a
  const temp=await mkdtemp(join(tmpdir(),'moomole-candidate-'))
  try{
    // Retry the read-only transfer safely without printing URLs; verify exact archive bytes.
    const zip=join(temp,'candidate.zip')
    const {open}=await import('node:fs/promises')
    let ok=false
    for(let attempt=1;attempt<=3&&!ok;attempt++){
      const fd=await open(zip,'w')
      try{gh('/actions/artifacts/'+selected.id+'/zip',['ignore',fd.fd,'ignore'])}catch{}finally{await fd.close()}
      ok=(await stat(zip)).size===selected.size_in_bytes && 'sha256:'+await digest(zip,'sha256')===selected.digest
    }
    if(!ok)throw Error('Artifact archive size/digest mismatch')
    const names=evidence?[`evidence-${arch}.json`]:[`MooMole-${version}-mac-${arch}.dmg`,`asset-${arch}.json`]
    const entries=spawnSync('unzip',['-Z1',zip],{encoding:'utf8',maxBuffer:128*1024})
    if(entries.status!==0 || JSON.stringify(entries.stdout.trim().split(/\r?\n/).sort())!==JSON.stringify([...names].sort()))throw Error('Unexpected ZIP entries')
    // Extract only exact flat entries as byte streams. No ZIP paths or symlinks are installed.
    for(const name of names){
      if(evidence){
        const result=spawnSync('unzip',['-p',zip,name],{maxBuffer:128*1024})
        if(result.status!==0 || result.error || !result.stdout?.length || result.stdout.length>128*1024) throw Error('Invalid compact evidence ZIP entry')
        const f=await open(join(temp,name),'wx')
        try{await f.writeFile(result.stdout)}finally{await f.close()}
        continue
      }
      const f=await open(join(temp,name),'wx')
      const r=spawnSync('unzip',['-p',zip,name],{stdio:['ignore',f.fd,'ignore']})
      await f.close()
      if(r.status!==0) throw Error('ZIP extraction failed')
    }
    if(evidence) {
      const receipt=JSON.parse(await readFile(join(temp,names[0]),'utf8'))
      validateEvidence(receipt,{a,runId,version,commit,arch})
    } else await verifyReceipt(temp,version,commit,arch)
    await mkdir(resolve(output),{recursive:true})
    for(const name of names) await copyFile(join(temp,name),resolve(output,name),constants.COPYFILE_EXCL)
    console.log('Verified '+(evidence?'compact evidence':'candidate archive')+': '+arch+' '+commit)
  }finally{await rm(temp,{recursive:true,force:true})}
}
export function validateEvidence(e,{a,runId,version,commit,arch}) {
  if(e.schemaVersion!==1 || e.repository!==repo || e.runId!==runId || e.artifactId!==a.id || e.artifactDigest!==a.digest || e.receipt?.nativeVerified!==true) throw Error('Wrong compact evidence provenance')
  return validateReceipt(e.receipt,version,commit,arch)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [runIdText,arch,version,commit,output,mode]=process.argv.slice(2)
  if(mode && mode!=='--evidence') throw Error('Unknown collection mode')
  await collect({runIdText,arch,version,commit,output,evidence:mode==='--evidence'})
}
