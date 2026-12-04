# Pre-flight (run before every push)
```sh
cargo fmt --all -- --check
cargo clippy --locked --features desktop --all-targets -- -D warnings
cargo test --locked --features desktop
node --test ui/tests/*.test.mjs
for f in $(git ls-files '*.sh'); do bash -n "$f"; done
shellcheck $(git ls-files '*.sh')
actionlint
scripts/check-version.sh
```
Release path touched (`release.yml`, `native.yml`, version scripts, a version): `gh workflow run release.yml --ref <branch>` and `gh run watch`, with a pre-release version set if a beta is next.

## Failure log
| Date | Run | Failed | Missed check / fix |
| --- | --- | --- | --- |
| 2026-12-04 | [47238344032](https://github.com/AnisAbdellatif/pdfpresent/actions/runs/47238344032) | Release dry run: `startup_failure`, zero jobs | Release's `build` caller must grant `actions: read` because `native.yml` requests it for `dedupe`, even when that job is skipped. Require green Native CI and a successful dry run before tagging. |
