"""Collect notices from the locked Windows runtime dependencies and fonts."""

import argparse
import json
import re
import runpy
import subprocess
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
NOTICE = re.compile(r"^(licen[cs]e|copying|notice|copyright|unlicense)(?:[-._]|$)", re.I)
SUPPLEMENTAL_LICENSES = {
    "alloc-stdlib-0.3.0": (
        "alloc-stdlib-0.3.0.txt",
        "https://raw.githubusercontent.com/dropbox/rust-alloc-no-stdlib/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE",
    ),
    "selectors-0.41.0": (
        "selectors-0.41.0.txt",
        "https://www.mozilla.org/media/MPL/2.0/index.815ca599c9df.txt",
    ),
    "webview2-com-0.39.1": (
        "webview2-rs-0.39.1.txt",
        "https://raw.githubusercontent.com/wravery/webview2-rs/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE",
    ),
    "webview2-com-sys-0.39.1": (
        "webview2-rs-0.39.1.txt",
        "https://raw.githubusercontent.com/wravery/webview2-rs/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE",
    ),
}
WEBVIEW_NOTICE = b"""Microsoft Edge WebView2 Runtime

The Windows installer downloads the Microsoft Evergreen Bootstrapper when
WebView2 is missing. This requires internet access. The portable executable
requires WebView2 to be installed. Neither file includes the WebView2 runtime.

Download and Microsoft Software License Terms for the Evergreen installers
https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download-section

Microsoft distribution documentation
https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution

The webview2-com and webview2-com-sys licenses cover the Rust bindings.
Microsoft WebView2 SDK and Runtime are separate components.
"""


def notice_paths(directory):
    paths = []
    for path in directory.iterdir():
        if NOTICE.match(path.name) and path.is_file():
            paths.append(path)
        if path.name.lower() in {"license", "licenses"} and path.is_dir():
            paths.extend(child for child in path.rglob("*") if child.is_file())
    return sorted(paths)


def javascript_notices():
    notices = runpy.run_path(str(ROOT / "scripts/pack-android-notices.py"))["notice_files"]()
    notices["fonts/Manrope-OFL.txt"] = (ROOT / "brand/fonts/manrope-OFL.txt").read_bytes()
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    for name, metadata in sorted(lock.items()):
        package = ROOT / name
        manifest = package / "package.json"
        if not name or metadata.get("dev") or not manifest.is_file():
            continue
        if json.loads(manifest.read_text(encoding="utf-8"))["version"] != metadata["version"]:
            raise ValueError(f"{name} does not match the npm lockfile")
        for path in notice_paths(package):
            notices[f"npm/{name.removeprefix('node_modules/')}/{path.relative_to(package).as_posix()}"] = path.read_bytes()
    return notices


def windows_cargo_notices(supplement):
    metadata = json.loads(subprocess.check_output(
        [
            "cargo", "metadata", "--locked", "--offline", "--format-version", "1",
            "--filter-platform", "x86_64-pc-windows-msvc",
            "--manifest-path", str(ROOT / "src-tauri/Cargo.toml"),
        ],
        encoding="utf-8",
    ))
    packages = {package["id"]: package for package in metadata["packages"]}
    nodes = {node["id"]: node for node in metadata["resolve"]["nodes"]}
    pending = [metadata["resolve"]["root"]]
    included = set()
    while pending:
        package_id = pending.pop()
        if package_id in included:
            continue
        package = packages[package_id]
        if all(target["kind"] == ["proc-macro"] for target in package["targets"]):
            continue
        included.add(package_id)
        pending.extend(
            dependency["pkg"] for dependency in nodes[package_id]["deps"]
            if any(edge["kind"] is None for edge in dependency["dep_kinds"])
        )

    notices = {}
    supplemental = {}
    missing = []
    index = [
        "Cargo normal dependency graph for x86_64-pc-windows-msvc",
        "This index records the license declarations and files in the local, locked crate sources.",
        "",
    ]
    for package_id in sorted(included, key=lambda key: (packages[key]["name"], packages[key]["version"])):
        package = packages[package_id]
        name = f'{package["name"]}-{package["version"]}'
        directory = Path(package["manifest_path"]).parent
        paths = notice_paths(directory)
        if package["license_file"]:
            path = directory / package["license_file"]
            if path not in paths:
                paths.append(path)
        index.append(f'{name} | {package["license"] or "See license file"}')
        if not paths and package_id in metadata["workspace_members"] and package["license"] == "MIT":
            index.append("  PlainDo/LICENSE")
            continue
        if not paths and name in SUPPLEMENTAL_LICENSES:
            file, source = SUPPLEMENTAL_LICENSES[name]
            destination = f"rust/{name}/LICENSE"
            if file not in supplemental:
                if supplement is None:
                    with urlopen(source, timeout=30) as response:
                        supplemental[file] = response.read()
                else:
                    supplemental[file] = (supplement / file).read_bytes()
            notices[destination] = supplemental[file]
            index.extend((f"  {destination}", f"  Source: {source}"))
            if name == "selectors-0.41.0":
                index.append("  Package source: https://crates.io/crates/selectors/0.41.0")
            continue
        if not paths:
            missing.append(name)
            index.append("  No separate notice file in the local crate package.")
            if package["repository"]:
                index.append(f'  {package["repository"]}')
        for path in paths:
            relative = path.resolve().relative_to(directory.resolve()).as_posix()
            destination = f"rust/{name}/{relative}"
            index.append(f"  {destination}")
            notices[destination] = path.read_bytes()
    notices["rust/DEPENDENCIES.txt"] = ("\n".join(index) + "\n").encode()
    return notices, missing, len(included)


def installer_notices(cache):
    nsis = cache / "NSIS-3.13"
    plugin = cache / "NSIS-plugins/nsis_tauri_utils-0.6.1"
    sources = {
        "installer/nsis-3.13/COPYING": nsis / "COPYING",
        "installer/nsis-3.13/Modern-UI-License.txt": nsis / "Docs/Modern UI 2/License.txt",
        "installer/nsis-tauri-utils-0.6.1/LICENSE-MIT": plugin / "LICENSE_MIT",
        "installer/nsis-tauri-utils-0.6.1/LICENSE-APACHE-2.0": plugin / "LICENSE_APACHE-2.0",
    }
    return {name: path.read_bytes() for name, path in sources.items()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--supplement", type=Path, help="Use local copies of supplemental license files.")
    parser.add_argument("--tauri-cache", required=True, type=Path)
    arguments = parser.parse_args()
    output = arguments.output
    notices = javascript_notices()
    rust, missing, crate_count = windows_cargo_notices(arguments.supplement)
    notices.update(rust)
    notices.update(installer_notices(arguments.tauri_cache))
    notices["installer/WebView2.txt"] = WEBVIEW_NOTICE
    with ZipFile(output, "x") as archive:
        for name, contents in sorted(notices.items()):
            if not contents.strip():
                raise ValueError(f"Empty notice: {name}")
            archive.writestr(ZipInfo(name), contents)
    with ZipFile(output) as archive:
        if archive.testzip() is not None or any(archive.read(name) != contents for name, contents in notices.items()):
            raise ValueError("The archived notices did not match their source files")
    print(f"Verified {len(notices)} notice files and indexed {crate_count} Rust packages.")
    if missing:
        print("No separate file in the local crate package: " + ", ".join(sorted(missing)))


if __name__ == "__main__":
    main()
