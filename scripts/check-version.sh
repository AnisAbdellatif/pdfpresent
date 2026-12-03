#!/usr/bin/env bash
# Fails unless every manifest carries the same version. With an argument (a tag
# such as v1.2.0-beta.1, or a bare version) it must also equal that.
# Prints the version on success.
set -euo pipefail
cd "$(dirname "$0")/.."

lock() { awk -v n="$1" '$0 == "name = \"" n "\"" { getline; gsub(/version = |"/, ""); print; exit }' Cargo.lock; }
versions=(
  "src-tauri/Cargo.toml=$(sed -nE 's/^version = "(.*)"$/\1/p' src-tauri/Cargo.toml | head -1)"
  "crates/presenter-core/Cargo.toml=$(sed -nE 's/^version = "(.*)"$/\1/p' crates/presenter-core/Cargo.toml | head -1)"
  "tauri.conf.json=$(sed -nE 's/^[[:space:]]*"version": "(.*)",?$/\1/p' src-tauri/tauri.conf.json | head -1)"
  "Cargo.lock:pdfpresent=$(lock pdfpresent)"
  "Cargo.lock:presenter-core=$(lock presenter-core)"
)

first=${versions[0]#*=}
for entry in "${versions[@]}"; do
  if [ -z "${entry#*=}" ] || [ "${entry#*=}" != "$first" ]; then
    echo "manifests disagree or a version is missing: ${versions[*]}" >&2
    exit 1
  fi
done

if [ $# -ge 1 ] && [ "${1#v}" != "$first" ]; then
  echo "version mismatch: wanted ${1#v}, manifests say $first" >&2
  exit 1
fi
echo "$first"
