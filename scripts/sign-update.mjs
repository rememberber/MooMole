// Sign the final two native DMG assets, not a mutable branch registry.
import { createPrivateKey, createPublicKey, createHash, sign, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, writeFile, stat, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { collect, verifyReceipt, validateReceipt } from './release-candidate.mjs'

export async function signRelease(directory, version, commit, notes, privateKey, pinnedHex, receipts) {
  if (!/^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/.test(version || '') ||
      !/^[a-f0-9]{40}$/.test(commit || '') || Buffer.byteLength(notes) > 96 * 1024) throw new Error('Invalid release identity')
  const pub = createPublicKey(privateKey)
  if (privateKey.asymmetricKeyType !== 'ed25519' ||
      pub.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex') !== pinnedHex.trim()) {
    throw new Error('MooMole signing key does not match the pinned public key')
  }
  if(receipts && (!Array.isArray(receipts) || receipts.length!==2 || new Set(receipts.map(r=>r.architecture)).size!==2)) throw Error('Missing or ambiguous candidate receipts')
  const assets = []
  for (const architecture of ['arm64', 'x64']) {
    const fileName = `MooMole-${version}-mac-${architecture}.dmg`
    if(receipts){
      const r=validateReceipt(receipts.find(r=>r.architecture===architecture),version,commit,architecture)
      assets.push({platform:r.platform,architecture,packageType:r.packageType,fileName,url:`https://github.com/rememberber/MooMole/releases/download/v${version}/${fileName}`,size:r.size,sha512:r.sha512})
      continue
    }
    const path = join(directory, fileName)
    const info = await stat(path)
    if (!info.isFile() || info.size <= 0 || info.size > 1024 ** 3) throw new Error('Invalid DMG ' + fileName)
    const hash = createHash('sha512')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    assets.push({ platform: 'darwin', architecture, packageType: 'dmg', fileName,
      url: `https://github.com/rememberber/MooMole/releases/download/v${version}/${fileName}`,
      size: info.size, sha512: hash.digest('hex') })
  }
  const body = Buffer.from(JSON.stringify({schemaVersion:1,productId:'io.github.rememberber.moomole',
    repository:'rememberber/MooMole',tag:`v${version}`,commit,version,notes,assets},null,2)+'\n')
  const message = Buffer.concat([Buffer.from('moomole-restart-update-v1\n'),body])
  const signature = sign(null,message,privateKey)
  if (signature.length !== 64 || !verify(null,message,pub,signature)) throw new Error('Signature self-check failed')
  await writeFile(join(directory,'restart-update.json'),body,{flag:'wx'})
  await writeFile(join(directory,'restart-update.json.sig'),signature,{flag:'wx'})
  return assets
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [directory, version, commit, notesFile, mode, armRun, intelRun] = process.argv.slice(2)
  let receipts
  if(mode==='--ci-evidence'){
    if(process.env.GITHUB_ACTIONS==='true') throw Error('Compact signing is a local-only operation')
    const dir=await mkdtemp(join(tmpdir(),'moomole-sign-evidence-'))
    try {
      for(const [arch,runIdText] of [['arm64',armRun],['x64',intelRun]])await collect({runIdText,arch,version,commit,output:dir,evidence:true})
      receipts=await Promise.all(['arm64','x64'].map(async arch=>JSON.parse(await readFile(join(dir,`evidence-${arch}.json`),'utf8')).receipt))
    } finally {await rm(dir,{recursive:true,force:true})}
  } else {
    if(mode)throw Error('Unknown signing mode')
    for (const arch of ['arm64','x64']) await verifyReceipt(directory,version,commit,arch)
  }
  const keyFile = process.env.MOOMOLE_LOCAL_SIGNING_KEY_FILE
  if (keyFile && process.env.GITHUB_ACTIONS === 'true') throw Error('Local key file is only supported outside GitHub Actions')
  const key = keyFile ? createPrivateKey(await readFile(keyFile)) : createPrivateKey({key:Buffer.from(process.env.MOOMOLE_OTA_SIGNING_KEY_PKCS8_BASE64 || '', 'base64'),format:'der',type:'pkcs8'})
  await signRelease(directory,version,commit,await readFile(notesFile,'utf8'),key,
    await readFile(new URL('../src-tauri/src/update-public-key.hex',import.meta.url),'utf8'),receipts)
  console.log('MooMole signed both exact native DMG identities.')
}
