// Collect only an exact successful same-repository workflow candidate. No tag/publish writes.
import { spawnSync } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { digest } from './upload-release.mjs'
const repo='rememberber/MooMole'
export function validateCandidate(run,artifacts,{runId,commit,arch}){
  if(!['arm64','x64'].includes(arch) || !/^[a-f0-9]{40}$/.test(commit) ||
    run.id!==runId || run.head_sha!==commit || run.status!=='completed' || run.conclusion!=='success' ||
    run.event!=='workflow_dispatch' || run.repository?.full_name!==repo || run.head_repository?.full_name!==repo ||
    run.path?.split('@')[0]!=='.github/workflows/release.yml') throw Error('Wrong or unverified candidate build')
  const matches=artifacts.filter(a=>a.name==='moomole-mac-'+arch)
  if(matches.length!==1) throw Error('Missing or ambiguous architecture artifact')
  const a=matches[0]
  if(a.expired || !Number.isSafeInteger(a.id) || !Number.isSafeInteger(a.size_in_bytes) || a.size_in_bytes<=0 ||
    a.size_in_bytes>1024**3 || !/^sha256:[a-f0-9]{64}$/.test(a.digest??'') ||
    a.workflow_run?.id!==runId || a.workflow_run?.head_sha!==commit) throw Error('Invalid artifact provenance')
  return a
}
export async function verifyReceipt(dir,version,commit,arch) {
  if(!/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{40}$/.test(commit) || !['arm64','x64'].includes(arch)) throw Error('Invalid receipt identity')
  const name=`MooMole-${version}-mac-${arch}.dmg`
  const r=JSON.parse(await readFile(join(dir,`asset-${arch}.json`),'utf8'))
  if(r.version!==version || r.commit!==commit || r.architecture!==arch || r.platform!=='darwin' ||
    r.packageType!=='dmg' || r.fileName!==name || r.nativeVerified!==true || !Number.isSafeInteger(r.size) ||
    r.size<=0 || r.size>1024**3 || (await stat(join(dir,name))).size!==r.size ||
    !/^[a-f0-9]{128}$/.test(r.sha512??'') || await digest(join(dir,name),'sha512')!==r.sha512) throw Error('Unverified native candidate '+arch)
  return r
}
async function main(){
  const [runIdText,arch,version,commit,output]=process.argv.slice(2)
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
  const temp=await mkdtemp(join(tmpdir(),'moomole-candidate-'))
  try{
    // Retry the read-only transfer safely without printing URLs; verify exact archive bytes.
    const zip=join(temp,'candidate.zip')
    const {open}=await import('node:fs/promises')
    let ok=false
    for(let attempt=1;attempt<=3&&!ok;attempt++){
      const fd=await open(zip,'w')
      try{gh('/actions/artifacts/'+a.id+'/zip',['ignore',fd.fd,'ignore'])}catch{}finally{await fd.close()}
      ok=(await stat(zip)).size===a.size_in_bytes && 'sha256:'+await digest(zip,'sha256')===a.digest
    }
    if(!ok)throw Error('Artifact archive size/digest mismatch')
    const names=[`MooMole-${version}-mac-${arch}.dmg`,`asset-${arch}.json`]
    const entries=spawnSync('unzip',['-Z1',zip],{encoding:'utf8',maxBuffer:128*1024})
    if(entries.status!==0 || JSON.stringify(entries.stdout.trim().split(/\r?\n/).sort())!==JSON.stringify([...names].sort()))throw Error('Unexpected ZIP entries')
    // Extract only exact flat entries as byte streams. No ZIP paths or symlinks are installed.
    for(const name of names){
      const f=await open(join(temp,name),'wx')
      const r=spawnSync('unzip',['-p',zip,name],{stdio:['ignore',f.fd,'ignore']})
      await f.close()
      if(r.status!==0) throw Error('ZIP extraction failed')
    }
    await verifyReceipt(temp,version,commit,arch)
    await mkdir(resolve(output),{recursive:true})
    for(const name of names) await copyFile(join(temp,name),resolve(output,name),constants.COPYFILE_EXCL)
    console.log('Verified candidate archive and native receipt: '+arch+' '+commit)
  }finally{await rm(temp,{recursive:true,force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main()
