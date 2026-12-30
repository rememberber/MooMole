import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {validateCandidate,validateEvidence,verifyReceipt} from './release-candidate.mjs'

const commit='a'.repeat(40),repo='rememberber/MooMole',runId=1234,arch='x64'
const run={id:runId,head_sha:commit,status:'completed',conclusion:'success',event:'workflow_dispatch',repository:{full_name:repo},head_repository:{full_name:repo},path:'.github/workflows/release.yml'}
const artifact={id:45,name:'moomole-mac-x64',expired:false,size_in_bytes:100,digest:'sha256:'+'c'.repeat(64),workflow_run:{id:runId,head_sha:commit}}
const wanted={runId,commit,arch}
test('candidate is bound to successful same-repository release run and archive digest',()=>{
  assert.equal(validateCandidate(run,[artifact],wanted).id,45)
  for(const bad of [{head_sha:'b'.repeat(40)},{conclusion:'failure'},{head_repository:{full_name:'fork/MooMole'}},{path:'.github/workflows/check.yml'},{event:'push'}])
    assert.throws(()=>validateCandidate({...run,...bad},[artifact],wanted))
  for(const bad of [{expired:true},{digest:null},{workflow_run:{id:999,head_sha:commit}},{name:'moomole-mac-arm64'}])
    assert.throws(()=>validateCandidate(run,[{...artifact,...bad}],wanted))
  assert.throws(()=>validateCandidate(run,[artifact,artifact],wanted))
})
test('native receipt is bound to exact architecture, version, commit and bytes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'moomole-receipt-test-'))
  try{
    const version='0.4.1',fileName='MooMole-0.4.1-mac-x64.dmg',bytes=Buffer.from('fixture')
    const r={version,commit,architecture:arch,platform:'darwin',packageType:'dmg',fileName,nativeVerified:true,size:bytes.length,sha512:createHash('sha512').update(bytes).digest('hex')}
    await writeFile(join(dir,fileName),bytes)
    const receipt=join(dir,'asset-x64.json')
    await writeFile(receipt,JSON.stringify(r))
    assert.equal((await verifyReceipt(dir,version,commit,arch)).fileName,fileName)
    for(const bad of [{nativeVerified:false},{commit:'b'.repeat(40)},{architecture:'arm64'},{sha512:'0'.repeat(128)}]){
      await writeFile(receipt,JSON.stringify({...r,...bad}))
      await assert.rejects(verifyReceipt(dir,version,commit,arch))
    }
    await writeFile(receipt,JSON.stringify(r))
    await writeFile(join(dir,fileName),'modified')
    await assert.rejects(verifyReceipt(dir,version,commit,arch))
  }finally{await rm(dir,{recursive:true,force:true})}
})


test('compact evidence must bind immutable native archive and exact build identity',()=>{
  const r={version:'0.6.1',commit,architecture:arch,platform:'darwin',packageType:'dmg',fileName:'MooMole-0.6.1-mac-x64.dmg',size:50,sha512:'b'.repeat(128),nativeVerified:true}
  const e={schemaVersion:1,repository:repo,runId,artifactId:artifact.id,artifactDigest:artifact.digest,receipt:r}
  const options={a:artifact,runId,version:'0.6.1',commit,arch}
  assert.deepEqual(validateEvidence(e,options),r)
  for (const bad of [{schemaVersion:2},{repository:'fork/MooMole'},{runId:999},{artifactId:46},{artifactDigest:'sha256:'+'a'.repeat(64)},{receipt:{...r,version:'0.6.2'}},{receipt:{...r,commit:'b'.repeat(40)}},{receipt:{...r,nativeVerified:false}}]) assert.throws(()=>validateEvidence({...e,...bad},options))
  const a={...artifact,id:56,name:'moomole-evidence-x64',size_in_bytes:100}
  assert.equal(validateCandidate(run,[a],{...wanted,evidence:true}).id,56)
  assert.throws(()=>validateCandidate(run,[{...a,size_in_bytes:200000}],{...wanted,evidence:true}))
  assert.throws(()=>validateCandidate(run,[artifact],{...wanted,evidence:true}))
})
