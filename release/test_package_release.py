import base64
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from uuid import uuid4
import zipfile


ROOT = Path(__file__).resolve().parents[1]
PACKAGE = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
LICENSE = b"Fixture runtime license\n"
UNIX_NODE = b'#!/bin/sh\nprintf "%s\\n" "$@"\n'


@contextmanager
def temporary_workspace():
    scratch = Path(tempfile.gettempdir()) / f"heatmap release {uuid4().hex}"
    scratch.mkdir()
    try:
        yield scratch
    finally:
        shutil.rmtree(scratch)


class PackageReleaseTest(unittest.TestCase):
    def build(self, scratch, platform, arch, *, include_license=True):
        runtime = scratch / "extracted node runtime"
        runtime.mkdir()
        node = runtime / ("node.exe" if platform == "windows" else "bin/node")
        node.parent.mkdir(exist_ok=True)
        node.write_bytes(b"fixture Windows node\n" if platform == "windows" else UNIX_NODE)
        if platform != "windows":
            node.chmod(0o755)
        if include_license:
            (runtime / "LICENSE").write_bytes(LICENSE)
        out = scratch / "release archives"
        build = subprocess.run(
            [sys.executable, str(ROOT / "release/package.py"), "--runtime-dir", str(runtime),
             "--platform", platform, "--arch", arch, "--out", str(out)],
            cwd=scratch, capture_output=True, text=True, timeout=30,
        )
        return build, out, node

    def test_builds_portable_release_archives_for_all_targets(self):
        for platform in ("windows", "linux", "macos"):
            for arch in ("x64", "arm64"):
                with self.subTest(platform=platform, arch=arch), temporary_workspace() as scratch:
                    build, out, node = self.build(scratch, platform, arch)
                    self.assertEqual(build.returncode, 0, build.stderr or build.stdout)
                    windows = platform == "windows"
                    extension = "zip" if windows else "tar.gz"
                    archive = out / f"{PACKAGE['name']}-{PACKAGE['version']}-{platform}-{arch}.{extension}"
                    launcher = PACKAGE["name"] + (".cmd" if windows else "")
                    bundled_node = f"runtime/{node.name}"
                    if windows:
                        with zipfile.ZipFile(archive) as release:
                            self.assert_payload(release.read, launcher, bundled_node, node)
                            script = release.read(launcher).decode().lower()
                            for token in ("%~dp0", "%*", "node.exe", "cli.mjs"):
                                self.assertIn(token, script)
                            self.assertTrue(release.read(PACKAGE["name"] + ".ps1"))
                            if os.name == "nt" and arch == "x64" and shutil.which("node.exe"):
                                self.assert_powershell_launcher(release, scratch)
                    else:
                        with tarfile.open(archive, "r:gz") as release:
                            self.assert_payload(lambda name: release.extractfile(name).read(), launcher, bundled_node, node)
                            for executable in (launcher, bundled_node):
                                self.assertEqual(release.getmember(executable).mode & 0o777, 0o755)
                            if os.name == "posix":
                                self.assert_unix_launcher(release, scratch, launcher, bundled_node)

    def assert_payload(self, read, launcher, bundled_node, node):
        self.assertTrue(read(launcher))
        self.assertEqual(read(bundled_node), node.read_bytes())
        self.assertEqual(read("runtime/LICENSE"), LICENSE)
        for name in (
            "package.json", "README.md", "src/cli.mjs", "src/report/index.html",
            "src/report/page.js", "src/report/style.css", "demo/suite.json",
            "docs/03-integration.md", "codex-plugin/skills/rule-report/SKILL.md",
        ):
            self.assertTrue(read(name), name)

    def assert_unix_launcher(self, release, scratch, launcher, bundled_node):
        installed = scratch / "relocated release"
        for name in (launcher, bundled_node):
            destination = installed / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(release.extractfile(name).read())
            destination.chmod(release.getmember(name).mode)
        launched = subprocess.run(
            [str(installed / launcher), "demo", "--out", "output with spaces"],
            cwd=scratch, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(launched.returncode, 0, launched.stderr)
        cli, *arguments = launched.stdout.splitlines()
        self.assertEqual((scratch / cli).resolve(), installed / "src/cli.mjs")
        self.assertEqual(arguments, ["demo", "--out", "output with spaces"])

    def assert_powershell_launcher(self, release, scratch):
        installed = scratch / "relocated release"
        launcher = PACKAGE["name"] + ".ps1"
        for name in (launcher, "runtime/node.exe", "src/cli.mjs"):
            path = installed / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(release.read(name))
        shutil.copyfile(shutil.which("node.exe"), installed / "runtime/node.exe")
        (installed / "src/cli.mjs").write_text("console.log(JSON.stringify(process.argv.slice(2)));\n", encoding="utf-8")
        action = 'Ran "npm test" using the fixtures.'
        launched = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
             str(installed / launcher), "usage", "add", "--action", action],
            cwd=scratch, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(launched.returncode, 0, launched.stderr)
        self.assertEqual(json.loads(launched.stdout), ["usage", "add", "--action", action])

        script_path = str(installed / launcher).replace("'", "''")
        pipeline = (
            "$ErrorActionPreference = 'Stop'\n"
            f"$result = & '{script_path}' 'usage' 'add' '--action' '{action}' | ConvertFrom-Json\n"
            "if ($null -eq $result) { throw 'The launcher bypassed the PowerShell pipeline.' }\n"
            f"$expected = @('usage', 'add', '--action', '{action}')\n"
            "if (($result -join '\n') -cne ($expected -join '\n')) { throw 'Arguments changed in the pipeline.' }\n"
            "Write-Output 'Pipeline passed'\n"
        )
        encoded = base64.b64encode(pipeline.encode("utf-16-le")).decode("ascii")
        captured = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
            cwd=scratch, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(captured.returncode, 0, captured.stderr)
        self.assertEqual(captured.stdout.strip(), "Pipeline passed")

    def test_rejects_runtime_with_no_license(self):
        with temporary_workspace() as scratch:
            build, out, _ = self.build(scratch, "windows", "x64", include_license=False)
            self.assertNotEqual(build.returncode, 0)
            self.assertIn("license", (build.stderr + build.stdout).lower())
            self.assertEqual(list(out.glob("*.zip")), [])
