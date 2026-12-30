# MooMole release & update maintenance

[← Project README](../README.md)

This is a maintainer guide, not the user installation procedure. MooMole versioned DMGs are ad-hoc signed and the restart updater verifies a separate product-specific Ed25519 manifest. No Apple Developer ID or notarization is implied. Keep the local app, independent CLI and signed app-update channel separate.

## Verification before release

- Confirm the same version is used by the npm package, Rust package, Tauri app and release notes; prepare both Apple Silicon (`arm64`) and Intel (`x64`) packages from the exact same committed source.
- Use the toolchains pinned in [the release workflow](../.github/workflows/release.yml), `npm ci`, and the pinned engine revision in [engine.mjs](../scripts/engine.mjs). The release runner fetches the exact Mole revision before restoring the Go dependency/build cache, keys that cache on its `go.sum`, then rechecks the revision and source tree before building both engine helpers. The cache is only an acceleration, never a substitute for the pinned source and actual build.
- Run `npm test`, `npm run test:ui`, `npm audit`, and `npm run audit:rust`. UI tests use synthetic APIs and never perform real cleanup; Rust native tests run with release packaging. OSV reports include cross-platform dependencies and can reflect database lag: a successful scan alone is not a claim of zero vulnerabilities.
- On Apple Silicon after building the DMG, `npm run test:native-update` exercises the native restart / failure rollback using a temporary key, HOME and isolated WebKit profile. It does not perform Mole operations.

## Build once: CI-only large-file path (preferred when both hosted architectures succeed)

For the exact committed version and SHA, manually dispatch **Release MooMole** with `target=all` (or separate architecture dispatches). Both successful jobs publish an immutable package archive and a compact evidence archive. No signing secret is needed. Each evidence archive binds the source SHA, version, architecture, native package verification, DMG size/SHA-512, GitHub run ID and package artifact ID/SHA-256.

On the trusted local signing machine, make a new empty directory, then sign **only** the authenticated compact evidence. This downloads the tiny evidence archives directly from the GitHub API, checks each archive's exact SHA-256 and size, and verifies its link to the corresponding successful package run and immutable artifact. It never downloads the DMGs or transfers the private key.

```bash
mkdir release-metadata
MOOMOLE_LOCAL_SIGNING_KEY_FILE=/path/to/local-private.pem \
  npm run release:sign -- release-metadata VERSION COMMIT release-notes/VERSION.md --ci-evidence ARM_RUN INTEL_RUN
```

Create the exact tag and unpublished draft only when authorized, then dispatch **Verify and stage MooMole release** on the exact source revision, supplying the two run IDs, draft ID and base64 of the two locally signed metadata files. Use `base64 < release-metadata/restart-update.json | tr -d '\n'` and equivalent for the `.sig`; use short release notes below 48 KiB of signed JSON (the workflow inputs are bounded). The signature is public metadata, not a private key. The workflow downloads original build artifacts within GitHub, checks their API archive SHA-256 values, receipts and DMG SHA-512, verifies the pinned Ed25519 signature and commit/tag binding, uploads all five assets, confirms their server-side SHA-256 and size, and publishes only a small `moomole-draft-verification` receipt. It cannot mark the draft public. Confirm the successful exact promotion run and all five remote asset records against its receipt before authorizing public publication. Download full files locally only for isolated native spot checks, anomalies, or trusted local ARM fallback.

If any candidate/evidence is missing, expired, ambiguous, changed or from the wrong run/source, the process stops; never downgrade to unchecked hashes. Legacy pre-evidence builds and trusted local ARM candidates can use the fully verified manual route below. Hosted ARM runner capacity cancellation is not a hosted ARM success.

## Manual full-package route (local ARM fallback or native spot checks)

Use the exact committed version and SHA as `VERSION` and `COMMIT` below. Substitute your actual values.

1. In GitHub Actions, manually dispatch **Release MooMole** for Intel (`target=x64`) and concurrently build Apple Silicon locally:

   ```bash
   npm ci
   npm run engine
   npm run release:package -- --stage release-assets arm64 VERSION COMMIT
   ```

   Alternatively choose `all` to build both candidate architectures in Actions. The packaging script builds the frontend once, runs Rust tests with the same macOS deployment target, release profile and custom protocol as Tauri, and packages from that validated build. It verifies DMG, architecture and app signature read-only.

2. After the exact candidate workflow succeeds, collect its artifact rather than rebuilding:

   ```bash
   npm run release:collect -- RUN_ID x64 VERSION COMMIT release-assets
   # Run with arm64 instead if collecting the ARM candidate too.
   ```

   Collection validates repository, commit, successful workflow, source ZIP SHA-256 and native acceptance receipt. If the exact candidate is missing or invalid, rebuild it; do not reuse assets from another commit.

3. After both candidates have been verified, create and push the new version tag only when authorized, and locally sign the final DMG metadata using the product's own key:

   ```bash
   MOOMOLE_LOCAL_SIGNING_KEY_FILE=/path/to/local-private.pem \
     npm run release:sign -- release-assets VERSION COMMIT release-notes/VERSION.md
   (cd release-assets && shasum -a 512 *.dmg > SHA512SUMS)
   ```

4. Create an unpublished GitHub release draft for the tag and upload the verified assets:

   ```bash
   npm run release:upload -- DRAFT_ID release-assets
   ```

   The upload tool checks the tag commit, signature manifest and five expected assets: both architecture DMGs, `restart-update.json`, `restart-update.json.sig` and `SHA512SUMS`. Uploads are parallel, already-verified attachments are skipped, ambiguous results are queried before retry, and remote attachments are not overwritten or deleted by this script. Incomplete starter attachments require a deliberate manual check.

5. Confirm all five attachment sizes and SHA-256 values match; publish only after verification. After public publication, update the old-version discovery manifest, retaining prior entries and pointing to the newly published stable release. Verify the stable updater entry point and both public DMGs. Update all three root READMEs' versioned links, bundled-engine version if changed and release-note links; refresh screenshots using [synthetic fixtures](screenshots/README.md) when the UI meaningfully changes.

`npm run release:package` without `--stage` can validate uncommitted local changes but does not create signable candidate evidence. Source build and publication remain separate. If a standard HTTP(S) proxy is needed for candidate downloads, configure `HTTPS_PROXY` only for that process; do not embed personal proxy settings in the project or skip integrity checks.

## Signing keys and remote signing

Use a distinct Ed25519 key for MooMole. The manifest binds product ID, version, release tag, source commit, architecture, final DMG size and SHA-512. Sign the final verified DMGs, then upload and verify the draft before publication. The updater also checks the application identity, version, architecture and ad-hoc signature after a read-only DMG mount.

Local signing is the default. GitHub Actions can build candidates without any signing key. Only when the repository administrator explicitly opts into remote signing, configure the Actions repository variable `MOOMOLE_SIGN_IN_ACTIONS=true` and a dedicated Actions secret `MOOMOLE_OTA_SIGNING_KEY_PKCS8_BASE64` (PKCS#8 DER Base64 matching the app's embedded public key). Do not commit, disclose or reuse signing keys across products.

## Runtime update behavior

The app checks signed stable metadata after startup and hourly when enabled, silently downloads a verified package if configured, and requires explicit restart confirmation. Downloads have bounded retries and resume only when a strong ETag and exact Content-Range agree. Signature, size and final SHA-512 verification are mandatory even after a resumed download.

No install while Mole tasks or scans are running. Replacement waits for the old app to exit and confirms the new UI and bundled engine are healthy. Failure with an exited new app may roll back; uncertain state preserves both apps without killing processes. Local Mole history, user files and WebKit settings are preserved. Confirmed old app backups are eligible for cleanup after seven days; ambiguous recovery data must not be automatically deleted. Protected or non-writable installs require manual verified DMG replacement. Never advise bypassing Gatekeeper or system protections globally.

The user's download URLs belong to the publicly published release, never the draft or temporary candidate storage. [Official releases](https://github.com/rememberber/MooMole/releases).
