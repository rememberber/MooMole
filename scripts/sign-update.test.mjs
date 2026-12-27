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
