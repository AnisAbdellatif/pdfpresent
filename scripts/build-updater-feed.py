#!/usr/bin/env python3
"""Builds the Tauri updater feed (latest.json) for one release from the installers in a directory.

  scripts/build-updater-feed.py --dist dist --version 0.1.0-beta.1 --tag v0.1.0-beta.1 \
      --repo owner/name --out feed/latest.json [--keep-if-newer existing.json]
  scripts/build-updater-feed.py --self-test

Every .sig is verified with minisign against the pubkey in tauri.conf.json before the file is
written: the updater validates the whole feed, so one bad entry would block every platform.
--keep-if-newer leaves --out unwritten when that feed already offers a newer version.
"""
import argparse, base64, datetime, json, pathlib, re, subprocess, sys, tempfile

# updater platform -> installer file pattern (the build matrix names them; see native.yml)
PLATFORMS = {
    "darwin-aarch64": "PDFPresent-mac-arm64.app.tar.gz",
    "darwin-x86_64": "PDFPresent-mac-x64.app.tar.gz",
    "linux-x86_64": "*.AppImage",
    "windows-x86_64": "*-setup.exe",
}


def key(version):
    """Sort key for semver precedence: a release outranks its own pre-releases."""
    core, _, pre = version.partition("-")
    ids = [(0, int(i), "") if i.isdigit() else (1, 0, i) for i in pre.split(".")] if pre else None
    return tuple(map(int, core.split("."))), (1, []) if ids is None else (0, ids)


def verify(file, sig, pubkey_b64, tmp, version):
    pub = pathlib.Path(tmp, "pub")
    pub.write_bytes(base64.b64decode(pubkey_b64))
    minisig = pathlib.Path(tmp, "sig")
    minisig.write_bytes(base64.b64decode(sig))
    subprocess.run(["minisign", "-V", "-p", pub, "-x", minisig, "-m", file], check=True, capture_output=True)
    # requireSignedVersion: the signed (trusted) comment must carry the feed version.
    if f"version:{version}" not in base64.b64decode(sig).decode().split("trusted comment:")[-1].split("\n")[0].split("\t"):
        sys.exit(f"{file.name}: signature is not bound to version {version} (sign with --app-version)")


def build(dist, version, tag, repo, pubkey):
    platforms = {}
    with tempfile.TemporaryDirectory() as tmp:
        for platform, pattern in PLATFORMS.items():
            files = [f for f in dist.glob(pattern) if f.is_file()]
            if len(files) != 1:
                sys.exit(f"{platform}: expected one {pattern} in {dist}, found {len(files)}")
            sig = (files[0].parent / (files[0].name + ".sig")).read_text().strip()
            verify(files[0], sig, pubkey, tmp, version)
            url = f"https://github.com/{repo}/releases/download/{tag}/{files[0].name}"
            platforms[platform] = {"signature": sig, "url": url}
    return {
        "version": version,
        "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }


def self_test():
    assert key("0.1.0") > key("0.1.0-beta.2") > key("0.1.0-beta.1") > key("0.0.9")
    assert key("0.1.0-beta.10") > key("0.1.0-beta.9") and key("1.0.0-rc.1") > key("1.0.0-beta.9")
    print("ok")


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--self-test", action="store_true")
    a.add_argument("--dist", type=pathlib.Path)
    a.add_argument("--version")
    a.add_argument("--tag")
    a.add_argument("--repo")
    a.add_argument("--out", type=pathlib.Path)
    a.add_argument("--keep-if-newer", type=pathlib.Path)
    a.add_argument("--pubkey", help="base64 minisign public key (default: the one in tauri.conf.json)")
    args = a.parse_args()
    if args.self_test:
        return self_test()
    if not all([args.dist, args.version, args.tag, args.repo, args.out]):
        a.error("--dist, --version, --tag, --repo and --out are required")
    if args.keep_if_newer and args.keep_if_newer.is_file():
        existing = json.loads(args.keep_if_newer.read_text())["version"]
        if key(existing) > key(args.version):
            print(f"{args.out}: kept, the feed already offers newer {existing}")
            return
    pubkey = args.pubkey or json.loads(pathlib.Path("src-tauri/tauri.conf.json").read_text())["plugins"]["updater"]["pubkey"]
    feed = build(args.dist, args.version, args.tag, args.repo, pubkey)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(feed, indent=2) + "\n")
    print(f"{args.out}: {args.version}, {len(feed['platforms'])} platforms verified")


main()
