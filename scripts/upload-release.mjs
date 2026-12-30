// Local signing stays local. Upload only verified PUBLIC artifacts into an exact draft.
// Never overwrite uploaded files, delete remote assets, change tags or publish a release.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const repo='rememberber/MooMole'
export const digest = async (file, algorithm) => {
  const h=createHash(algorithm)
  for await(const chunk of createReadStream(file)) h.update(chunk)
  return h.digest('hex')
}

export async function verifyPublicAssets(dir, pinned) {
  const body=await readFile(join(dir,'restart-update.json'))
  const sig=await readFile(join(dir,'restart-update.json.sig'))
  if (!/^[a-f0-9]{64}$/.test(pinned.trim())) throw Error('Bad pinned public key')
  const pub=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(pinned.trim(),'hex')]),format:'der',type:'spki'})
  if(sig.length!==64 || !verify(null, Buffer.concat([Buffer.from('moomole-restart-update-v1\n'),body]),pub,sig)) throw Error('Invalid release signature')
  const m=JSON.parse(body)
  if(m.schemaVersion!==1 || m.repository!==repo || m.productId!=='io.github.rememberber.moomole' ||
    !/^\d+\.\d+\.\d+$/.test(m.version) || m.tag!=='v'+m.version || !/^[a-f0-9]{40}$/.test(m.commit) ||
    !Array.isArray(m.assets) || m.assets.length!==2) throw Error('Invalid signed release identity')
  const names=[]
  for(const arch of ['arm64','x64']){
    const fileName=`MooMole-${m.version}-mac-${arch}.dmg`, a=m.assets.find(a=>a.architecture===arch)
    if(!a || a.platform!=='darwin' || a.packageType!=='dmg' || a.fileName!==fileName ||
      a.url!==`https://github.com/${repo}/releases/download/${m.tag}/${fileName}` ||
      !Number.isSafeInteger(a.size) || a.size<=0 || a.size>1024**3 || !/^[a-f0-9]{128}$/.test(a.sha512) ||
      (await stat(join(dir,fileName))).size!==a.size || await digest(join(dir,fileName),'sha512')!==a.sha512) throw Error('DMG receipt mismatch '+arch)
    names.push(fileName)
  }
  const sums=(await readFile(join(dir,'SHA512SUMS'),'utf8')).trim().split(/\r?\n/).sort()
  const expected=m.assets.map(a=>a.sha512+'  '+a.fileName).sort()
  if(JSON.stringify(sums)!==JSON.stringify(expected)) throw Error('SHA512SUMS does not match signed manifest')
  names.push('SHA512SUMS','restart-update.json','restart-update.json.sig')
  const files=await Promise.all(names.map(async name=>({name,file:join(dir,name),size:(await stat(join(dir,name))).size,digest:'sha256:'+await digest(join(dir,name),'sha256')})))
  return {tag:m.tag,commit:m.commit,files}
}

export async function uploadVerified({id,tag,files,getDraft,upload,pause=sleep,retries=3}) {
  const required=new Map(files.map(f=>[f.name,f]))
  const check=async()=>{
    const d=await getDraft()
    if(d.id!==id || d.tag_name!==tag || d.draft!==true) throw Error('Exact release is not a draft')
    const assets=new Map()
    for(const a of d.assets){
      const f=required.get(a.name)
      if(!f || assets.has(a.name)) throw Error('Unexpected draft asset '+a.name)
      if(a.state==='uploaded' && (a.size!==f.size || a.digest!==f.digest)) throw Error('Existing asset digest mismatch: '+a.name)
      if(a.state!=='uploaded' && a.state!=='starter') throw Error('Unexpected asset state '+a.name)
      assets.set(a.name,a)
    }
    return assets
  }
  const initial=await check()
  if([...initial.values()].some(a=>a.state==='starter')) throw Error('Draft has an incomplete starter asset; inspect it before retrying (no automatic deletion)')
  // Two DMGs can transfer concurrently; the small metadata files use a third lane.
  const queue=[...files]
  let error
  async function worker(){
    while(queue.length && !error){
      const f=queue.shift()
      try {
        for(let attempt=1;attempt<=retries;attempt++){
          const old=(await check()).get(f.name)
          if(old?.state==='uploaded') break
          if(old){
            let ready=false
            for(let n=0;n<3;n++){
              await pause(2000*(n+1))
              if((await check()).get(f.name)?.state==='uploaded'){ready=true;break}
            }
            if(ready)break
            throw Error('Incomplete draft asset '+f.name+'; inspect it before retrying (no automatic deletion)')
          }
          try { await upload(f) } catch(e) {
            // A timeout may have committed successfully. Always query draft before retry.
            if(attempt===retries){
              await pause(2000)
              if((await check()).get(f.name)?.state!=='uploaded') throw Error('Upload unconfirmed: '+f.name)
              break
            }
            await pause(attempt*2000)
            continue
          }
          const newAsset=(await check()).get(f.name)
          if(newAsset?.state!=='uploaded') {
            if(attempt===retries) throw Error('Upload not confirmed: '+f.name)
            await pause(attempt*2000)
            continue
          }
          break
        }
      }catch(e){error??=e}
    }
  }
  await Promise.all(Array.from({length:3},worker))
  if(error) throw error
  const final=await check()
  if(final.size!==files.length || files.some(f=>final.get(f.name)?.state!=='uploaded')) throw Error('Incomplete draft')
}
async function main(){
  const [idText,dir]=process.argv.slice(2)
  if(!/^\d+$/.test(idText??'') || !dir || process.argv.length!==4) throw Error('Usage: npm run release:upload -- DRAFT_ID ASSET_DIR')
  const id=Number(idText)
  if(!Number.isSafeInteger(id) || id<=0) throw Error('Invalid draft ID')
  const verified=await verifyPublicAssets(resolve(dir),await readFile(new URL('../src-tauri/src/update-public-key.hex',import.meta.url),'utf8'))
  const auth=process.env.GH_TOKEN || process.env.GITHUB_TOKEN || spawnSync('gh',['auth','token','--hostname','github.com'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).stdout?.trim()
  if(!auth) throw Error('Authenticate with gh first')
  const headers={Authorization:'Bearer '+auth,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'MooMole-release'}
  const request=async(host,path,opts={})=>{
    const response=await fetch('https://'+host+'/repos/'+repo+path,{...opts,headers:{...headers,...opts.headers},redirect:'error',signal:AbortSignal.timeout(120000)})
    if(!response.ok) throw Error('GitHub HTTP '+response.status)
    return response.json()
  }
  const get=path=>request('api.github.com',path)
  let ref=(await get('/git/ref/tags/'+encodeURIComponent(verified.tag))).object
  for(let n=0;ref.type==='tag' && n<5;n++)ref=(await get('/git/tags/'+ref.sha)).object
  if(ref.type!=='commit' || ref.sha!==verified.commit) throw Error('Signed manifest commit differs from existing release tag')
  await uploadVerified({...verified,id,getDraft:()=>get('/releases/'+id),
    upload:f=>request('uploads.github.com','/releases/'+id+'/assets?name='+encodeURIComponent(f.name),
      {method:'POST',headers:{'Content-Type':'application/octet-stream','Content-Length':String(f.size)},body:createReadStream(f.file),duplex:'half'})})
  if(process.env.MOOMOLE_RELEASE_EVIDENCE){
    const draft=await get('/releases/'+id)
    if(draft.id!==id || draft.tag_name!==verified.tag || draft.draft!==true || draft.assets.length!==verified.files.length || verified.files.some(f=>draft.assets.filter(a=>a.name===f.name && a.size===f.size && a.digest===f.digest && a.state==='uploaded').length!==1)) throw Error('Draft changed after verification')
    await writeFile(process.env.MOOMOLE_RELEASE_EVIDENCE,JSON.stringify({schemaVersion:1,repository:repo,releaseId:id,tag:verified.tag,commit:verified.commit,draft:true,runId:process.env.GITHUB_RUN_ID,armRun:process.env.ARM_RUN,intelRun:process.env.INTEL_RUN,signatureVerified:true,assets:draft.assets.map(a=>({id:a.id,name:a.name,size:a.size,digest:a.digest}))},null,2)+'\n',{flag:'wx'})
  }
  console.log('All five draft assets verified by size and SHA-256; draft remains unpublished.')
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) await main()
