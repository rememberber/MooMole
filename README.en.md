<p align="center"><img src="src/logo.png" alt="MooMole logo" width="84"></p>

<h1 align="center">MooMole</h1>

<p align="center">English · <a href="README.md">简体中文</a> · <a href="README.ja-JP.md">日本語</a></p>
<p align="center">A lightweight, unofficial macOS desktop interface for Mole CLI. Preview first, understand the impact, then choose what to do.</p>

> **Independent, unofficial project for learning and research.** System operations are performed by [Mole CLI](https://github.com/tw93/Mole). Review their scope and back up important data before proceeding. For the official product, visit [mole.fit](https://mole.fit/).

## Download & install

**0.6.1** · macOS 14 (Sonoma) or later · Apple Silicon and Intel supported.

| Mac processor | Download |
| --- | --- |
| Apple Silicon (M-series, arm64) | [MooMole 0.6.1 DMG](https://github.com/rememberber/MooMole/releases/download/v0.6.1/MooMole-0.6.1-mac-arm64.dmg) |
| Intel (x64) | [MooMole 0.6.1 DMG](https://github.com/rememberber/MooMole/releases/download/v0.6.1/MooMole-0.6.1-mac-x64.dmg) |

[Latest release](https://github.com/rememberber/MooMole/releases/latest) · [0.6.1 release notes](release-notes/0.6.1.md) · [SHA512SUMS](https://github.com/rememberber/MooMole/releases/download/v0.6.1/SHA512SUMS)

1. Choose the package for the processor shown in **Apple menu → About This Mac**.
2. If verifying the download, run `shasum -a 512 MooMole-0.6.1-mac-arm64.dmg` (substitute the Intel filename if needed) and compare with the matching line in SHA512SUMS.
3. Open the DMG, drag MooMole into Applications, then launch the installed app. Do not run it permanently from the mounted image.
4. Releases are ad-hoc signed, not Apple Developer ID-signed or notarized. If macOS blocks opening, verify the source and integrity before considering Apple's [safe opening guidance](https://support.apple.com/en-us/102445). Do not disable system protections.

The application already includes its Mole engine. **Homebrew, a separate Mole CLI, Node.js, Rust and Go are not required to use the packaged app.**

## Screenshots

![MooMole preview-first cleaning interface](docs/screenshots/zh-CN-clean.png)

All screenshots are generated from the current UI with simulated application and system data; no real disk scan, uninstall or cleanup was performed. [More screenshots and reproduction steps](docs/screenshots/README.md).

## What you can do

| Feature | Workflow |
| --- | --- |
| **Clean** | Run `mole clean` in preview mode first, review the output, then confirm execution; manage the whitelist through Mole's own interface. |
| **Uninstall** | Search/filter apps by name, path and source, inspect selections and known size, then preview and confirm. Re-check application identities before direct execution; ambiguous, same-name or hidden selections are blocked. |
| **Optimize** | Preview OS maintenance through `mole optimize`, review and explicitly confirm; Mole handles permissions and its native whitelist. |
| **Disk Usage** | Choose a folder or enter a path, compare sizes and reveal items in Finder. Large folders show 100 items per page. Search and sort cover all results. You can cancel a scan and see when results are incomplete or unavailable. |
| **System Status** | View available CPU, GPU, memory pressure, swap, disks (including external volumes), temperature, network and proxy data; unknown measurements stay unknown and stale results are labelled. |
| **History** | Filter local operations and outcomes, inspect Mole removal logs, open Trash. Permanently deleted items cannot be restored. |
| **Settings** | Chinese, English and Japanese; system light/dark appearance; independent CLI management, app version, release notes and signed restart updates. |

## Use safely

Begin with System Status or Disk Usage, then choose **Clean → Preview first**. Review the actual Mole output and whitelist and confirm only the items you intend to remove. A preview is not a guarantee: file state and permissions can change, and items that cannot be read might be absent from it. Make backups before running cleanup or uninstallation. MooMole does not bypass Mole's confirmations or automatically enter terminal input or passwords.

If macOS denies access, review the exact needed permission in System Settings → Privacy & Security. Only grant broader access (including Full Disk Access) when you understand and accept its scope; do not grant it merely to eliminate a warning. Administrative prompts belong to Mole and must be confirmed by you. Running tasks/scans block ordinary closing and restart installation; request a graceful stop first, with explicit confirmation required before any forced stop.

System maintenance runs locally without a service, daemon, app database or remote telemetry. Network access is used for checking/downloading app updates, querying Mole's official release and Homebrew recipe, and explicitly requested standalone CLI installation or upgrading.

## Bundled engine vs. standalone Mole CLI

Builds from this source tree include a pinned [Mole 1.78.0 revision](https://github.com/tw93/Mole/tree/4dd5c5a7cd04e9e3d9f1d7a4c912fc546a0b938b). The bundled, verified engine changes only with a MooMole app update. A newer upstream Mole release does not automatically add its changes or fixes to this app.

**Settings → Mole CLI management** distinguishes four versions: bundled engine, recognized local CLI installations, official upstream stable release, and the Homebrew core formula. These are queried separately rather than treated as one version. The local CLI is optional and installing it cannot replace the bundled engine.

- With Homebrew installed, a separately confirmed install or upgrade runs `brew install homebrew/core/mole` or `brew upgrade homebrew/core/mole`.
- A recognized official script installation uses its own `mole update`; unrecognized installations receive official instructions instead of arbitrary execution.
- Standalone CLI updates never run silently. They use an independent terminal session, exclude other tasks/scans while running, and re-detect versions afterwards. A newer or unknown local version is not automatically downgraded.

[Official Mole release](https://github.com/tw93/Mole/releases/latest) · [Homebrew formula](https://formulae.brew.sh/formula/mole) · [Official installation instructions](https://github.com/tw93/Mole#quick-start)

## App updates

Since 0.6.1, automatic checks and silent verified downloads of public stable releases are enabled by default for new profiles. Existing saved preferences are preserved; both check and download can be controlled in Settings. Checks run after startup and hourly while the app is open. **Installation always requires your explicit restart confirmation.**

The updater verifies an independent Ed25519-signed manifest, release identity, architecture, size and SHA-512, then verifies the application and ad-hoc code signature. Only after the old app has exited can the helper replace a writable installation. It waits for the new UI and bundled engine to become ready; if the new app has exited after a failed launch, it rolls back. If the state is uncertain, both apps are retained instead of forcibly killing processes. Local Mole history, user files and WebKit settings are not overwritten.

Maintenance runs at startup and every 24 hours. Successfully replaced old apps are kept for seven days; uncertain recovery files are preserved. For protected/non-writable installations or if running from a DMG, use the official DMG for manual updates. Users of 0.4.0 or earlier should install the current DMG manually once; restart updates were introduced in 0.4.1.

## Develop & contribute

React · TypeScript · Vite · Tauri 2 · Rust · bundled Mole with Go utilities.

Build on macOS 14+ with Xcode Command Line Tools, Node.js **20.19+ on the 20.x line or 22.12+**, Rust and Go. The release workflow pins Node **24.21.0**, Rust **1.99.0** and Go **1.26.0** for reproducibility.

```bash
npm ci
npm run engine      # prepare the pinned Mole resources
npm run desktop     # run the development app
npm run dmg         # build app and DMG
npm test            # release-tooling and signing tests
npx playwright install chromium
npm run test:ui     # synthetic-only UI regression (no native cleanup)
npm run audit:rust  # audit locked Rust dependencies via OSV
npm audit           # JavaScript dependency audit
```

`npm run engine -- --offline` requires the pinned Mole checkout and Go dependencies to be cached. [Maintainer release and signing guide](docs/release.md) · [Report an issue](https://github.com/rememberber/MooMole/issues) (remove passwords, account details, personal paths and real terminal contents from reports).

## License & acknowledgments

[GPL-3.0-only](LICENSE). Thanks to [Mole CLI](https://github.com/tw93/Mole) and its contributors; see [the bundled Mole license](third-party/Mole-LICENSE). MooMole is not affiliated with or endorsed by the official Mole project.
