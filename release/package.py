import argparse
import json
import os
from pathlib import Path
import sys
import tarfile
from tempfile import TemporaryDirectory
import zipfile


ROOT = Path(__file__).resolve().parents[1]
WINDOWS_LAUNCHER = b'@echo off\r\n"%~dp0runtime\\node.exe" "%~dp0src\\cli.mjs" %*\r\n'
UNIX_LAUNCHER = b'''#!/bin/sh
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
exec "$root/runtime/node" "$root/src/cli.mjs" "$@"
'''


def project_files(package):
    files = {}
    for relative in ("package.json", "README.md", *package["files"]):
        source = ROOT / relative
        if not source.exists():
            raise FileNotFoundError(f"Missing package input: {source}")
        for path in [source, *sorted(source.rglob("*"))]:
            if path.is_symlink():
                raise ValueError(f"Package input is a symbolic link: {path}")
            if path.is_file():
                files[path.relative_to(ROOT).as_posix()] = path
    return files


def write_unix_archive(destination, files, executable_names):
    def portable_header(entry):
        entry.mode = 0o755 if entry.name in executable_names else 0o644
        entry.uid = entry.gid = 0
        entry.uname = entry.gname = ""
        return entry

    with tarfile.open(destination, "w:gz") as archive:
        for name, path in files.items():
            archive.add(path, arcname=name, recursive=False, filter=portable_header)


def build(runtime_dir, platform, arch, out):
    windows = platform == "windows"
    node = runtime_dir / ("node.exe" if windows else "bin/node")
    license_path = runtime_dir / "LICENSE"
    for path in (node, license_path):
        if not path.is_file():
            raise FileNotFoundError(f"Missing runtime file: {path}")

    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    files = project_files(package)
    name = package["name"]
    version = package["version"]
    extension = "zip" if windows else "tar.gz"
    destination = out / f"{name}-{version}-{platform}-{arch}.{extension}"
    if destination.exists():
        raise FileExistsError(f"Archive already exists: {destination}")

    launcher_name = f"{name}.cmd" if windows else name
    node_name = f"runtime/{node.name}"
    out.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".package-", dir=out) as staging:
        launcher = Path(staging) / launcher_name
        launcher.write_bytes(WINDOWS_LAUNCHER if windows else UNIX_LAUNCHER)
        files.update({launcher_name: launcher, node_name: node, "runtime/LICENSE": license_path})

        staged_archive = Path(staging) / destination.name
        if windows:
            files[f"{name}.ps1"] = ROOT / "release/windows-launcher.ps1"
            with zipfile.ZipFile(staged_archive, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                for entry, path in files.items():
                    archive.write(path, arcname=entry)
        else:
            write_unix_archive(staged_archive, files, {launcher_name, node_name})
        os.link(staged_archive, destination)
    return destination


def main():
    parser = argparse.ArgumentParser(description="Build a portable release with an extracted Node.js runtime.")
    parser.add_argument("--runtime-dir", required=True, type=Path)
    parser.add_argument("--platform", required=True, choices=("windows", "linux", "macos"))
    parser.add_argument("--arch", required=True, choices=("x64", "arm64"))
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        print(build(args.runtime_dir, args.platform, args.arch, args.out))
    except (OSError, ValueError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
