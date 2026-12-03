#!/usr/bin/env python3
"""Stage pinned PDFium and its notices; never called implicitly by the app."""

import hashlib
import io
from pathlib import Path
import platform
import shutil
import sys
import tarfile
import tempfile
import urllib.request

VERSION = "chromium/8193"
ASSETS = {
    "linux-x64": (813982136, "36c4e0662cd8189e43a67632dc39ed895ff80d68d51213058f17cc2d186845d3"),
    "linux-arm64": (813982061, "b1277515589da87eff56325f56cbd2cf1c7e5a0cf9ab5ef82af46f3690d36792"),
    "win-x64": (813982510, "7af887b8d1644395b5b2f536c67e58c8901e6cd5d3ae78b6d1aa94e6cb92017f"),
    "mac-x64": (813982185, "01d8ffa1fb48a26ce0a397a10f2e2190be2dafeac66342521e57c9752a4e7cf0"),
    "mac-arm64": (813982164, "c300f2e27aa33b08d68ca0170491a0d99197eea932f63b817d57745d0ab22ca0"),
}
NOTICES = (
    "libpng.txt", "abseil.txt", "lcms.txt", "freetype.txt", "fast_float.txt",
    "agg23.txt", "llvm-libc.txt", "zlib.txt", "icu.txt", "simdutf.txt",
    "pdfium.txt", "harfbuzz.txt", "libjpeg_turbo.md", "libjpeg_turbo.ijg",
    "dragonbox-Apache2-LLVM.txt", "highway.txt", "libopenjpeg.txt", "dragonbox-Boost.txt",
)


def host_asset(key=None):
    """The host's asset, or `key`'s when cross-compiling (e.g. mac-x64 on an arm64 Mac)."""
    if key is None:
        system = {"Linux": "linux", "Windows": "win", "Darwin": "mac"}.get(platform.system())
        machine = platform.machine().lower()
        arch = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(machine)
        key = f"{system}-{arch}"
        if key not in ASSETS:
            raise ValueError(f"Unsupported host: {platform.system()} {machine}")
    elif key not in ASSETS:
        raise ValueError(f"Unknown platform {key}; expected one of {', '.join(ASSETS)}")
    library = {"linux": "lib/libpdfium.so", "win": "bin/pdfium.dll", "mac": "lib/libpdfium.dylib"}[key.split("-")[0]]
    return key, library


def download(key):
    asset_id, expected = ASSETS[key]
    urls = (
        f"https://github.com/bblanchon/pdfium-binaries/releases/download/{VERSION}/pdfium-{key}.tgz",
        f"https://api.github.com/repos/bblanchon/pdfium-binaries/releases/assets/{asset_id}",
    )
    error = None
    for url in urls:
        for _ in range(2):
            try:
                request = urllib.request.Request(url, headers={"Accept": "application/octet-stream", "User-Agent": "pdfpresent-build"})
                with urllib.request.urlopen(request, timeout=90) as response:
                    data = response.read(64 * 1024 * 1024 + 1)
                if len(data) > 64 * 1024 * 1024:
                    raise ValueError("PDFium archive exceeds 64 MiB")
                if hashlib.sha256(data).hexdigest() != expected:
                    raise ValueError(f"SHA256 mismatch for pdfium-{key}.tgz")
                return data
            except (OSError, ValueError) as exc:
                error = exc
    raise RuntimeError(f"Could not fetch verified PDFium: {error}")


def extract(data, library, destination):
    expected = {library: Path(library).name, "LICENSE": "LICENSE"}
    expected.update({f"licenses/{name}": f"licenses/{name}" for name in NOTICES})
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        members = archive.getmembers()
        for source, target in expected.items():
            matches = [member for member in members if member.name == source]
            if len(matches) != 1 or not matches[0].isfile() or not 0 < matches[0].size <= 64 * 1024 * 1024:
                raise ValueError(f"Missing, duplicate or unsafe PDFium member: {source}")
            path = destination / target
            path.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(matches[0]) as stream, path.open("xb") as output:
                shutil.copyfileobj(stream, output)


def self_test():
    def archive(member_type=tarfile.REGTYPE):
        data = io.BytesIO()
        with tarfile.open(fileobj=data, mode="w:gz") as output:
            for name in ["lib/libpdfium.so", "LICENSE", *(f"licenses/{name}" for name in NOTICES)]:
                member = tarfile.TarInfo(name)
                member.size = 1
                member.type = member_type if name == "lib/libpdfium.so" else tarfile.REGTYPE
                output.addfile(member, io.BytesIO(b"x"))
            extra = tarfile.TarInfo("../../unexpected")
            extra.size = 1
            output.addfile(extra, io.BytesIO(b"x"))
        return data.getvalue()

    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        extract(archive(), "lib/libpdfium.so", root / "valid")
        assert (root / "valid/libpdfium.so").read_bytes() == b"x"
        assert len(list((root / "valid").rglob("*"))) == len(NOTICES) + 3
        try:
            extract(archive(tarfile.SYMTYPE), "lib/libpdfium.so", root / "unsafe")
        except ValueError:
            pass
        else:
            raise AssertionError("Accepted symlink")
    assert host_asset("mac-x64") == ("mac-x64", "lib/libpdfium.dylib")
    assert host_asset("win-x64") == ("win-x64", "bin/pdfium.dll")
    try:
        host_asset("mac-ppc")
    except ValueError:
        pass
    else:
        raise AssertionError("Accepted unknown platform")
    print("PDFium staging self-test passed")


def main():
    if sys.argv[1:] == ["--self-test"]:
        self_test()
        return
    args = sys.argv[1:]
    if args and (len(args) != 2 or args[0] != "--platform"):
        raise ValueError("Usage: python3 -I scripts/fetch_pdfium.py [--self-test | --platform KEY]")
    key, library = host_asset(args[1] if args else None)
    destination = Path(__file__).resolve().parents[1] / "src-tauri/pdfium"
    data = download(key)
    with tempfile.TemporaryDirectory(prefix=".pdfium-", dir=destination.parent) as temporary:
        staged = Path(temporary) / "pdfium"
        extract(data, library, staged)
        if destination.exists() or destination.is_symlink():
            paths = [path.relative_to(staged) for path in staged.rglob("*") if path.is_file()]
            if destination.is_symlink() or any(not (destination / path).is_file() or (destination / path).read_bytes() != (staged / path).read_bytes() for path in paths):
                raise ValueError(f"Existing PDFium differs; remove {destination} explicitly before restaging")
        else:
            staged.rename(destination)
    print(f"Staged PDFium {VERSION} ({key}) in {destination}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, tarfile.TarError) as error:
        sys.exit(str(error))
