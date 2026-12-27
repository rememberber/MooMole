#!/usr/bin/env node
// Read-only OSV audit of registry package coordinates in Cargo.lock.
import { readFile } from 'node:fs/promises'

const lock = await readFile(new URL('../src-tauri/Cargo.lock', import.meta.url), 'utf8')
const packages = lock.split('[[package]]').flatMap(section => {
  const name = section.match(/^name = "([^"]+)"/m)?.[1]
  const version = section.match(/^version = "([^"]+)"/m)?.[1]
  const source = section.match(/^source = "([^"]+)"/m)?.[1]
  return name && version && source === 'registry+https://github.com/rust-lang/crates.io-index'
    ? [{ package: { name, ecosystem: 'crates.io' }, version }]
    : []
})
if (!packages.length) throw Error('Cargo.lock contained no crates.io package records')

const findings = []
for (let offset = 0; offset < packages.length; offset += 100) {
  const queries = packages.slice(offset, offset + 100)
  const response = await fetch('https://api.osv.dev/v1/querybatch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ queries }),
    signal: AbortSignal.timeout(45000),
  })
  if (!response.ok) throw Error(`OSV returned HTTP ${response.status}`)
  const { results } = await response.json()
  if (!Array.isArray(results) || results.length !== queries.length) throw Error('Incomplete OSV response')
  for (const [i, result] of results.entries()) {
    for (const advisory of result.vulns ?? []) {
      findings.push({ name: queries[i].package.name, version: queries[i].version, id: advisory.id })
    }
  }
}
console.log(JSON.stringify({ checked: packages.length, findings }, null, 2))
// Findings include target-specific dependencies, aliases, and informational
// advisories; their severity and reachability require separate review.
if (process.argv.includes('--strict') && findings.length) process.exitCode = 1
