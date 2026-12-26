// Runs the Tauri CLI with the project-local Rust/Go toolchains (if present) on PATH.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

export function toolchainEnv() {
  const cargo = resolve(root, '.cache/cargo')
  return {
    ...process.env,
    ...(existsSync(cargo) ? { CARGO_HOME: cargo, RUSTUP_HOME: resolve(root, '.cache/rustup') } : {}),
    PATH: [resolve(cargo, 'bin'), resolve(root, '.cache/toolchains/go/bin'), process.env.PATH]
      .filter(Boolean)
      .join(delimiter),
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!existsSync(resolve(root, 'src-tauri/resources/mole/mole'))) {
    console.error('Mole engine missing. Run `npm run engine` first.')
    process.exit(1)
  }
  const child = spawn(resolve(root, 'node_modules/.bin/tauri'), process.argv.slice(2), {
    stdio: 'inherit',
    env: toolchainEnv(),
  })
  child.on('exit', (code) => process.exit(code ?? 1))
}
