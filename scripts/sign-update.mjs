// Sign the final two native DMG assets, not a mutable branch registry.
import { createPrivateKey, createPublicKey, createHash, sign, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyReceipt } from './release-candidate.mjs'

export async function signRelease(directory, version, commit, notes, privateKey, pinnedHex) {
  if (!/^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/.test(version || '') ||
      !/^[a-f0-9]{40}$/.test(commit || '') || Buffer.byteLength(notes) > 96 * 1024) throw new Error('Invalid release identity')
  const pub = createPublicKey(privateKey)
  if (privateKey.asymmetricKeyType !== 'ed25519' ||
      pub.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex') !== pinnedHex.trim()) {
    throw new Error('MooMole signing key does not match the pinned public key')
  }
  const assets = []
  for (const architecture of ['arm64', 'x64']) {
    const fileName = `MooMole-${version}-mac-${architecture}.dmg`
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
  const [directory, version, commit, notesFile] = process.argv.slice(2)
  for (const arch of ['arm64','x64']) await verifyReceipt(directory,version,commit,arch)
  const keyFile = process.env.MOOMOLE_LOCAL_SIGNING_KEY_FILE
  if (keyFile && process.env.GITHUB_ACTIONS === 'true') throw Error('Local key file is only supported outside GitHub Actions')
  const key = keyFile ? createPrivateKey(await readFile(keyFile)) : createPrivateKey({key:Buffer.from(process.env.MOOMOLE_OTA_SIGNING_KEY_PKCS8_BASE64 || '', 'base64'),format:'der',type:'pkcs8'})
  await signRelease(directory,version,commit,await readFile(notesFile,'utf8'),key,
    await readFile(new URL('../src-tauri/src/update-public-key.hex',import.meta.url),'utf8'))
  console.log('MooMole signed both exact native DMGs.')
}
