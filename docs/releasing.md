# Releasing

`main` is stable, `dev` is integration. CI (`native.yml`) runs on pushes and PRs to both. Pushes to `dev` and `v*` tags build signed and notarized macOS apps; PRs and `main` pushes build unsigned.

## Signing
Apple secrets live in the GitHub `release` environment (deployable from `dev` and `v*` tags only):
`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_P8`.
The source is Proton Pass (vault Personal): *Developer ID Application certificate (.p12, CI signing)* and *App Store Connect API key (NetWarden CI)*. Reload with `scripts/load-signing-secrets.sh` (needs `pass-cli login` and `gh auth`), e.g. after renewing the certificate.
Tauri signs the `.app` with the hardened runtime, notarizes and staples it; CI then checks `codesign`, `stapler validate` and `spctl`. The `.dmg` itself is not separately signed. Windows and Linux builds are unsigned.

## Beta (from `dev`)
1. `scripts/set-version.sh X.Y.Z-beta.N`, commit, push `dev`, wait for green CI.
2. Dry run: `gh workflow run release.yml --ref dev` (builds signed, publishes nothing).
3. `git tag vX.Y.Z-beta.N && git push origin vX.Y.Z-beta.N`; watch the run. The release is a GitHub pre-release. Windows ships NSIS only for betas (MSI rejects pre-release versions).

## Stable (from `main`)
Merge `dev`, `scripts/set-version.sh X.Y.Z`, commit, push, green CI, dry run on `main`, tag `vX.Y.Z`.

Never move a released tag; fix forward with the next version.
