# Releasing

`main` is stable, `dev` is integration. CI (`native.yml`) runs on pushes and PRs to both. Pushes to `dev` and `v*` tags build signed and notarized macOS apps; PRs and `main` pushes build unsigned.

## Signing
Apple secrets live in the GitHub `release` environment (deployable from `dev` and `v*` tags only):
`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_P8`.
The source is Proton Pass (vault Personal): *Developer ID Application certificate (.p12, CI signing)* and *App Store Connect API key (NetWarden CI)*. Reload with `scripts/load-signing-secrets.sh` (needs `pass-cli login` and `gh auth`), e.g. after renewing the certificate.
Tauri signs the `.app` with the hardened runtime, notarizes and staples it; CI then checks `codesign`, `stapler validate` and `spctl`. The `.dmg` itself is not separately signed. Windows and Linux builds are unsigned.

## Auto-update
The app checks `https://anisabdellatif.github.io/pdfpresent/<channel>/latest.json` at startup (release builds only; Linux only as an AppImage) and offers to install. The channel is the one the installed build came from: a pre-release version reads `beta/`, otherwise `stable/`. A stable release writes both feeds (betas move onto newer stables); a beta writes `beta/` only; a feed never moves to an older version. The `feed` job in `release.yml` builds the feeds with `scripts/build-updater-feed.py`, verifying every `.sig` against the `pubkey` in `tauri.conf.json`, even in dry runs; `publish` pushes them to the `gh-pages` branch after the assets upload and before the release is published.
One-time setup: the repo must be public (installed apps fetch assets and feeds unauthenticated), Pages enabled (Settings > Pages > branch `gh-pages`, `/`), and `TAURI_SIGNING_PRIVATE_KEY` + `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` set in the `release` environment (`gh secret set NAME --env release < file`). Back the key up outside CI: if it is lost, installed apps can never verify another update (rotation needs a bridge release signed with the old key that ships the new `pubkey`).
First test by hand: install beta N, publish beta N+1, confirm the prompt, install and relaunch. Layout dialog > Updates has the channel switch (stored as `update-channel` in the app config dir) and a manual check. Switching to stable never downgrades: it waits for a newer stable.

## Beta (from `dev`)
1. `scripts/set-version.sh X.Y.Z-beta.N`, commit, push `dev`, wait for green CI.
2. Dry run: `gh workflow run release.yml --ref dev` (builds signed, publishes nothing).
3. `git tag vX.Y.Z-beta.N && git push origin vX.Y.Z-beta.N`; watch the run. The release is a GitHub pre-release. Windows ships NSIS only for betas (MSI rejects pre-release versions).

## Stable (from `main`)
Merge `dev`, `scripts/set-version.sh X.Y.Z`, commit, push, green CI, dry run on `main`, tag `vX.Y.Z`.

Never move a released tag; fix forward with the next version.
