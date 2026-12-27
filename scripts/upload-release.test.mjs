import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {generateKeyPairSync} from 'node:crypto'
import {signRelease} from './sign-update.mjs'
import {uploadVerified,verifyPublicAssets} from './upload-release.mjs'
const files=['a','b','c','d','e'].map(name=>({name,size:7,digest:'sha256:'+name.repeat(64)}))
function fixture(){
  const assets=[], calls=[]
  const getDraft=async()=>({id:42,tag_name:'v0.4.1',draft:true,assets:[...assets]})
  const upload=async f=>{calls.push(f.name);assets.push({...f,state:'uploaded'})}
  return {assets,calls,opts:{id:42,tag:'v0.4.1',files,getDraft,upload,pause:async()=>{}}}
}
test('resume skips verified assets, retries only after checking uncertain transfer',async()=>{
  const {assets,calls,opts}=fixture()
  assets.push({...files[0],state:'uploaded'})
  const upload=opts.upload, attempted=new Set()
  opts.upload=async f=>{
    if(f.name==='b'){await upload(f);throw Error('timeout after success')}
    if(f.name==='c'&&!attempted.has(f.name)){attempted.add(f.name);throw Error('timeout before success')}
    await upload(f)
  }
  await uploadVerified(opts)
  assert.equal(assets.length,5)
  assert.deepEqual(calls.sort(),['b','c','d','e'])
  await uploadVerified(opts)
  assert.equal(calls.length,4)
})
test('wrong draft, mismatched, unexpected, and incomplete remote assets fail closed',async()=>{
  for(const existing of [{...files[0],state:'uploaded',digest:'wrong'},{...files[0],state:'starter'}, {name:'unknown',state:'uploaded'}]){
    const {assets,opts}=fixture();assets.push(existing)
    await assert.rejects(uploadVerified(opts))
    assert.ok(assets.includes(existing))
  }
  const {opts,calls}=fixture()
  opts.getDraft=async()=>({id:42,tag_name:'v0.4.1',draft:false,assets:[]})
  await assert.rejects(uploadVerified(opts));assert.equal(calls.length,0)
})
test('release signature, manifest and checksums are verified before transfer',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'moomole-upload-test-'))
  try{
    const {privateKey,publicKey}=generateKeyPairSync('ed25519')
    const pinned=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex')
    for(const arch of ['arm64','x64'])await writeFile(join(dir,`MooMole-0.4.1-mac-${arch}.dmg`),arch+' fixture')
    const assets=await signRelease(dir,'0.4.1','a'.repeat(40),'notes',privateKey,pinned)
    await writeFile(join(dir,'SHA512SUMS'),assets.map(a=>a.sha512+'  '+a.fileName).join('\n')+'\n')
    assert.equal((await verifyPublicAssets(dir,pinned)).files.length,5)
    await assert.rejects(verifyPublicAssets(dir,'0'.repeat(64)))
    await writeFile(join(dir,'SHA512SUMS'),'bad')
    await assert.rejects(verifyPublicAssets(dir,pinned))
  }finally{await rm(dir,{recursive:true,force:true})}
})
