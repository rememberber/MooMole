# AGENTS.md

MooMole is a thin macOS desktop GUI (Tauri + React + TypeScript) around the bundled [Mole CLI](https://github.com/tw93/Mole).

## Core Principles

1. **Stay thin.** Do not reimplement Mole's scanning, cleanup, uninstall, optimization, or safety logic in Rust or TypeScript. Call the bundled Mole CLI directly.
2. **One-to-one mapping.**
   - Read-only views (`src-tauri/src/mole.rs`): `mole uninstall --list`, `mole analyze --json`, `mole status --json`, `mole history --json`.
   - Modifying tasks (`src-tauri/src/term.rs`): `mole clean`, `mole optimize`, `mole uninstall <apps...>` run in a real PTY (`portable-pty` + `xterm.js`) so Mole's own previews, confirmations, Trash routing, and `sudo` prompts work unchanged.
   - Never auto-answer prompts, parse terminal text to drive deletions, or bypass Mole's safety checks.
3. **Keep scope minimal.** Beyond the 5 Mole views, only keep: Mole operation history & Trash shortcut, signed DMG update check/download and safe restart replacement (`src-tauri/src/update.rs`), and i18n (`zh-CN`, `en`, `ja`). Do not add databases, background daemons, menu bar apps, or extra feature modules unless explicitly requested.
4. **No doc sprawl.** Keep code self-explanatory. Do not create spec/design doc trees for small changes.
5. **Attribution & disclaimer.** Preserve the notice in README and Settings that MooMole is an unofficial learning/research project used at the user's own risk, and credit the official Mole product (`https://mole.fit/zh/` / `https://mole.fit/`).
6. **Version sync.** Keep `version` identical in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`.

## Commands

- `npm run engine` (or `npm run engine -- --offline`): prepare `src-tauri/resources/mole`
- `npm run build`: type-check and build frontend
- `npm run desktop`: run Tauri app in dev mode
- `npm run dmg`: build `.app` and `.dmg`
