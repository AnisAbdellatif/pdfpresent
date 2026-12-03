# Releasing

`main` is stable, `dev` is integration. CI (`native.yml`) runs on pushes and PRs to both. Pushes to `dev` and `v*` tags build signed and notarized macOS apps; PRs and `main` pushes build unsigned.

## Signing
Apple secrets live in the GitHub `release` environment (deployable from `dev` and `v*` tags only):
`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_P8`.
The source is Proton Pass (vault Personal): *Developer ID Application certificate (.p12, CI signing)* and *App Store Connect API key (NetWarden CI)*. Reload with `scripts/load-signing-secrets.sh` (needs `pass-cli login` and `gh auth`), e.g. after renewing the certificate.
Tauri signs the `.app` with the hardened runtime, notarizes and staples it; CI then checks `codesign`, `stapler validate` and `spctl`. The `.dmg` itself is not separately signed. Windows and Linux builds are unsigned.

## Auto-update
The app checks `https://anisabdellatif.github.io/pdfpresent/<channel>/latest.json` at startup (release builds only; Linux only as an AppImage) and offers to install. The channel is the one the installed build came from: a pre-release version reads `beta/`, otherwise `stable/`. A stable release writes both feeds (betas move onto newer stables); a beta writes `beta/` only; a feed never moves to an older version. The `feed` job in `release.yml` builds the feeds with `scripts/build-updater-feed.py`, verifying every `.sig` against the `pubkey` in `tauri.conf.json`, in signed dry runs too; `publish` pushes them to the `gh-pages` branch after the assets upload and before the release is published.
One-time setup: the repo must be public (installed apps fetch assets and feeds unauthenticated), Pages enabled (Settings > Pages > branch `gh-pages`, `/`), and `TAURI_SIGNING_PRIVATE_KEY` + `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` set in the `release` environment (`gh secret set NAME --env release < file`). Back the key up outside CI: if it is lost, installed apps can never verify another update (rotation needs a bridge release signed with the old key that ships the new `pubkey`).
`requireSignedVersion` is on: the updater rejects an update whose signature does not carry the version the feed announces (a crafted feed cannot pair a new version with an older signed build). The `tauri build` bundler signs with the version; the hand-signed macOS archive uses `signer sign --app-version`, and the `feed` job refuses any `.sig` without it. This needs `@tauri-apps/cli` >= 2.13.0 in CI. Installs older than this change carry no such check and releases signed before it have no version, so they cannot be offered to builds with the flag on.
First test by hand: install beta N, publish beta N+1, confirm the prompt, install and relaunch. Layout dialog > Updates has the channel switch (stored as `update-channel` in the app config dir) and a manual check. Switching to stable never downgrades: it waits for a newer stable.

## Linux package repositories
Besides the AppImage, each release publishes GPG-signed apt and rpm repositories on Pages, so `apt upgrade` / `dnf upgrade` update the app (the in-app updater stays AppImage-only). The `feed` job runs `scripts/build-linux-repos.sh`, which writes `apt/<channel>/`, `rpm/<channel>/` and `pdfpresent.asc` into the feed; `publish` replaces those directories on `gh-pages`, so only the latest package per channel is kept. Channels follow the feeds: a stable release writes `beta` and `stable`, a beta writes `beta` only. Pre-release versions sort after their stable in dpkg, so keep users on one channel's URL.
One-time setup: create a signing key (`gpg --quick-gen-key 'PDFPresent releases <you@example.com>' ed25519 sign never`), then set `LINUX_REPO_GPG_PRIVATE_KEY` (`gpg --export-secret-keys --armor <id>`) and `LINUX_REPO_GPG_PASSPHRASE` (empty if none) in the `release` environment. Without the key a dry run skips the repos; a tag release fails (`REQUIRE_REPO_SIGNING=1`). A stable release leaves the beta repo and feed alone when the published beta is newer. Back the key up outside CI: if it is lost, users must re-trust a new one. rpm packages are unsigned (`gpgcheck=0`); only the repo metadata is signed (`repo_gpgcheck=1`).
Package name is `pdf-present`, command `pdfpresent`; x86_64/amd64 only (CI builds on `ubuntu-24.04`).

## Beta (from `dev`)
1. `scripts/set-version.sh X.Y.Z-beta.N`, commit, push `dev`, wait for green CI.
2. Dry run: `gh workflow run release.yml --ref dev` (builds signed, publishes nothing). Other refs (main, feature branches) build unsigned and skip the `feed` job. Tag builds fail if the Apple signing secrets are missing.
3. `git tag vX.Y.Z-beta.N && git push origin vX.Y.Z-beta.N`; watch the run. The release is a GitHub pre-release. Windows ships NSIS only for betas (MSI rejects pre-release versions).

## Stable (from `main`)
Merge `dev`, `scripts/set-version.sh X.Y.Z`, commit, push, green CI, dry run (unsigned build only, no feed), tag `vX.Y.Z`.

Never move a released tag; fix forward with the next version.
