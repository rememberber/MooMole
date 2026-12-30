import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, verify, createHash } from 'node:crypto'
import { signRelease } from './sign-update.mjs'

test('sign exact two artifacts and bind product/tag/commit/digests independently', async () => {
  const dir=await mkdtemp(join(tmpdir(),'moomole-signer-test-'))
  try {
    const {privateKey,publicKey}=generateKeyPairSync('ed25519')
    const anchor=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex')
    const args=[dir,'0.4.1','a'.repeat(40),'fixture',privateKey,anchor]
    await writeFile(join(dir,'MooMole-0.4.1-mac-arm64.dmg'),'arm fixture')
    await assert.rejects(signRelease(...args))
    await writeFile(join(dir,'MooMole-0.4.1-mac-x64.dmg'),'intel fixture')
    await assert.rejects(signRelease(...args.slice(0,5),'0'.repeat(64)))
    const assets=await signRelease(...args)
    assert.equal(assets.length,2)
    assert.equal(assets[0].sha512,createHash('sha512').update('arm fixture').digest('hex'))
    const body=await readFile(join(dir,'restart-update.json')),sig=await readFile(join(dir,'restart-update.json.sig'))
    assert.equal(verify(null,Buffer.concat([Buffer.from('moomole-restart-update-v1\n'),body]),publicKey,sig),true)
    assert.equal(verify(null,Buffer.concat([Buffer.from('mootool-restart-update-v1\n'),body]),publicKey,sig),false)
    await assert.rejects(signRelease(...args)) // no silent overwrite
  } finally { await rm(dir,{recursive:true,force:true}) }
})


test('compact evidence signs byte-identical metadata without either DMG on disk',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'moomole-compact-sign-'))
  try {
    const {privateKey,publicKey}=generateKeyPairSync('ed25519')
    const anchor=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex')
    const version='0.6.1',commit='a'.repeat(40)
    const receipts=['arm64','x64'].map(arch=>({platform:'darwin',architecture:arch,packageType:'dmg',fileName:`MooMole-${version}-mac-${arch}.dmg`,size:5,sha512:'b'.repeat(128),version,commit,nativeVerified:true}))
    const args=[dir,version,commit,'notes',privateKey,anchor]
    await assert.rejects(signRelease(...args,receipts.slice(0,1)))
    await assert.rejects(signRelease(...args,[receipts[0],receipts[0]]))
    await assert.rejects(signRelease(...args,[{...receipts[0],nativeVerified:false},receipts[1]]))
    await signRelease(...args,receipts)
    const body=await readFile(join(dir,'restart-update.json')),sig=await readFile(join(dir,'restart-update.json.sig'))
    assert.equal(verify(null,Buffer.concat([Buffer.from('moomole-restart-update-v1\n'),body]),publicKey,sig),true)
    assert.equal(JSON.parse(body).assets[1].sha512,receipts[1].sha512)
  } finally {await rm(dir,{recursive:true,force:true})}
})
