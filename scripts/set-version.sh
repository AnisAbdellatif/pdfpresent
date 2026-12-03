#!/usr/bin/env bash
# Sets the version everywhere scripts/check-version.sh looks:
#   scripts/set-version.sh 1.2.0          (stable, on main)
#   scripts/set-version.sh 1.2.0-beta.1   (beta, on dev)
# Commit every changed file with it.
# The perl programs read $ENV{V}; single quotes keep the shell out of them.
# shellcheck disable=SC2016
set -euo pipefail
cd "$(dirname "$0")/.."

v=${1:-}
semver='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$'
[[ $v =~ $semver ]] || { echo "usage: $0 <semver>  (got '$v')" >&2; exit 2; }

# perl behaves the same on macOS and Linux (sed -i does not); first match only.
set_first() { V="$v" perl -0pi -e "$1" "$2"; }

set_first 's/^version = ".*"$/version = "$ENV{V}"/m' src-tauri/Cargo.toml
set_first 's/^version = ".*"$/version = "$ENV{V}"/m' crates/presenter-core/Cargo.toml
set_first 's/^  "version": ".*",$/  "version": "$ENV{V}",/m' src-tauri/tauri.conf.json
set_first 's/(name = "pdfpresent"\nversion = ")[^"]*/$1$ENV{V}/' Cargo.lock
set_first 's/(name = "presenter-core"\nversion = ")[^"]*/$1$ENV{V}/' Cargo.lock

scripts/check-version.sh "$v" >/dev/null
echo "version set to $v"
