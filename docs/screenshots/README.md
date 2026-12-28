# Current UI gallery

[← Project README](../../README.md)

MooMole **0.6.1**, browser-rendered from the current production frontend using the project's explicit synthetic Tauri fixture. These are demonstration interfaces rather than a real Mac's storage inventory. The system status, versions, sample paths and application listings are simulated; the embedded engine version shown is the release's pinned 1.65.0. Upstream CLI version labels in screenshots are examples, not a continually refreshed live version.

| Chinese / light appearance | Japanese / dark appearance |
| --- | --- |
| ![Preview-first cleaning](zh-CN-clean.png) | ![Japanese cleaning view](ja-clean.png) |
| ![System status with synthetic data](zh-CN-status.png) | ![Japanese system status](ja-status.png) |
| ![Standalone CLI management](zh-CN-settings.png) | ![Japanese CLI settings](ja-settings.png) |

![Synthetic uninstall inventory](zh-CN-uninstall.png)

![Synthetic folder analysis](zh-CN-analyze.png)

## Reproduce without real disk access

From the repository root:

```bash
npm ci
npm run build
npx playwright install chromium
mkdir -p docs/screenshots
MOOMOLE_UI_SCREENSHOTS_DIR="$(pwd)/docs/screenshots" \
  node --test --test-name-pattern='seven-page navigation' scripts/test-ui.mjs
```

The test uses a temporary browser context, intercepts every native command with in-memory fixtures, rejects outbound network requests and asserts no native tasks were started. The matrix runs seven pages at 860×560 and 1040×700, with three locales and light/dark appearance; the retained screenshots are selected Chinese/light and Japanese/dark examples. The command may generate additional screenshots for all seven pages. Do not use actual personal screenshots or real operations to populate this gallery.
