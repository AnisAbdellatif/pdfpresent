#!/usr/bin/env bash
# Builds GPG-signed apt (flat) and rpm repositories from the installers in <dist>.
# usage: build-linux-repos.sh <dist> <out> <channel>...   -> <out>/{apt,rpm}/<channel>/, <out>/pdfpresent.asc
# Needs apt-ftparchive (apt-utils), createrepo_c and gpg. Env: REPO_GPG_PRIVATE_KEY (armored),
# optional REPO_GPG_PASSPHRASE. Without a key it does nothing (unsigned repos are not published),
# or fails when REQUIRE_REPO_SIGNING=1.
set -euo pipefail
dist=$1 out=$2
shift 2
if [ -z "${REPO_GPG_PRIVATE_KEY:-}" ]; then
  [ "${REQUIRE_REPO_SIGNING:-}" != 1 ] || { echo "REPO_GPG_PRIVATE_KEY unset but REQUIRE_REPO_SIGNING=1" >&2; exit 1; }
  echo "REPO_GPG_PRIVATE_KEY unset: skipping Linux repositories"; exit 0
fi
shopt -s nullglob
debs=("$dist"/*.deb) rpms=("$dist"/*.rpm)
[ ${#debs[@]} -gt 0 ] && [ ${#rpms[@]} -gt 0 ] || { echo "need a .deb and a .rpm in $dist" >&2; exit 1; }

export GNUPGHOME=$(mktemp -d)
trap 'rm -rf "$GNUPGHOME"' EXIT
printf '%s' "$REPO_GPG_PRIVATE_KEY" | gpg --batch --import
fpr=$(gpg --list-secret-keys --with-colons | awk -F: '/^fpr/ {print $10; exit}')
printf '%s' "${REPO_GPG_PASSPHRASE:-}" > "$GNUPGHOME/pass"
sign() { gpg --batch --yes --pinentry-mode loopback --passphrase-file "$GNUPGHOME/pass" -u "$fpr" "$@"; }

for ch in "$@"; do
  apt="$out/apt/$ch" rpm="$out/rpm/$ch"
  mkdir -p "$apt" "$rpm"
  cp "${debs[@]}" "$apt"
  cp "${rpms[@]}" "$rpm"
  (
    cd "$apt"
    apt-ftparchive packages . > Packages
    gzip -kf Packages
    apt-ftparchive release . > Release
    sign --clearsign -o InRelease Release
    sign -abs -o Release.gpg Release
  )
  createrepo_c --quiet "$rpm"
  sign --detach-sign --armor -o "$rpm/repodata/repomd.xml.asc" "$rpm/repodata/repomd.xml"
done
gpg --export --armor "$fpr" > "$out/pdfpresent.asc"
