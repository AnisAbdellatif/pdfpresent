#!/usr/bin/env bash
# Runs the release feed scripts against throwaway keys and dummy installers, so a broken feed step
# fails within a minute on every push instead of after the whole release matrix.
# Run from the repo root. Needs minisign, apt-ftparchive (apt-utils), createrepo_c, gpg, dpkg-deb, rpmbuild.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dist=$work/dist feed=$work/feed version=0.0.0-smoke.1
mkdir -p "$dist"

# Updater artifacts, signed like `tauri signer sign --app-version` does (version in the trusted comment).
minisign -G -W -p "$work/key.pub" -s "$work/key.sec" >/dev/null
for f in PDFPresent-mac-arm64.app.tar.gz PDFPresent-mac-x64.app.tar.gz PDFPresent_0.0.0_amd64.AppImage PDFPresent_0.0.0_x64-setup.exe; do
  echo "$f" > "$dist/$f"
  minisign -S -s "$work/key.sec" -m "$dist/$f" -x "$work/sig" -t "$(printf 'timestamp:0\tfile:%s\tversion:%s' "$f" "$version")" >/dev/null
  base64 -w0 "$work/sig" > "$dist/$f.sig"
done
pubkey=$(base64 -w0 "$work/key.pub")

# Minimal real packages: apt-ftparchive and createrepo_c read their headers.
mkdir -p "$work/deb/DEBIAN"
printf 'Package: pdfpresent-smoke\nVersion: 0.0.0\nArchitecture: amd64\nMaintainer: CI <ci@example.invalid>\nDescription: feed smoke\n' > "$work/deb/DEBIAN/control"
dpkg-deb --root-owner-group --build "$work/deb" "$dist/pdfpresent-smoke.deb" >/dev/null
printf 'Name: pdfpresent-smoke\nVersion: 0.0.0\nRelease: 1\nSummary: feed smoke\nLicense: MIT\nBuildArch: noarch\n%%description\nfeed smoke\n%%files\n' > "$work/smoke.spec"
rpmbuild -bb --quiet --define "_topdir $work/rpm" "$work/smoke.spec"
cp "$work"/rpm/RPMS/noarch/*.rpm "$dist/"

python3 -I scripts/build-updater-feed.py --self-test
python3 -I scripts/build-updater-feed.py --dist "$dist" --version "$version" --tag "v$version" \
  --repo owner/repo --out "$feed/beta/latest.json" --pubkey "$pubkey"
grep -q '"darwin-x86_64"' "$feed/beta/latest.json"
# --keep-if-newer must leave the feed alone when the published one is newer.
echo '{"version": "9.9.9"}' > "$work/newer.json"
python3 -I scripts/build-updater-feed.py --dist "$dist" --version "$version" --tag "v$version" \
  --repo owner/repo --out "$feed/stable/latest.json" --pubkey "$pubkey" --keep-if-newer "$work/newer.json"
[ ! -e "$feed/stable/latest.json" ] || { echo "--keep-if-newer overwrote a newer feed" >&2; exit 1; }

export GNUPGHOME=$work/gnupg
mkdir -m 700 "$GNUPGHOME"
gpg --batch --quiet --passphrase '' --quick-gen-key 'Feed smoke <smoke@example.invalid>' ed25519 sign never
REPO_GPG_PRIVATE_KEY=$(gpg --batch --armor --export-secret-keys) scripts/build-linux-repos.sh "$dist" "$feed" beta
gpg --batch --quiet --verify "$feed/apt/beta/InRelease"
gpg --batch --quiet --verify "$feed/rpm/beta/repodata/repomd.xml.asc" "$feed/rpm/beta/repodata/repomd.xml"
test -s "$feed/pdfpresent.asc"
echo "Feed smoke passed"
