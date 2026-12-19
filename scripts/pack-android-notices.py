"""Package the PlainDo and pinned Core license files for the Android release."""

import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
CORE_PACKAGES = ('@plaindo/dav-core', '@plaindo/gtdtxt-core', '@plaindo/gtdtxt-dav')


def mit_license(package_root):
    license_path = package_root / 'LICENSE'
    contents = license_path.read_bytes()
    if not contents.startswith(b'MIT License') or b'Permission is hereby granted' not in contents:
        raise ValueError(f'Expected an MIT license in {license_path.relative_to(ROOT)}.')
    return contents


def notice_files():
    lock = json.loads((ROOT / 'package-lock.json').read_text(encoding='utf-8'))['packages']
    notices = {'PlainDo/LICENSE': mit_license(ROOT)}
    for name in CORE_PACKAGES:
        package_root = ROOT / 'node_modules' / name
        installed = json.loads((package_root / 'package.json').read_text(encoding='utf-8'))
        pinned = lock[f'node_modules/{name}']
        if (
            installed['name'] != name
            or installed['version'] != pinned['version']
            or installed['license'] != 'MIT'
            or pinned['license'] != 'MIT'
        ):
            raise ValueError(f'Expected the locked MIT package for {name}.')
        notices[f'{name}/LICENSE'] = mit_license(package_root)

    dav_notices = ROOT / 'node_modules' / '@plaindo/dav-core/licenses'
    supplemental = sorted(path for path in dav_notices.iterdir() if path.is_file())
    if not supplemental:
        raise ValueError('DAV Core supplemental notices are missing.')
    for path in supplemental:
        contents = path.read_bytes()
        if not contents.strip():
            raise ValueError(f'DAV Core supplemental notice {path.name} is empty.')
        notices[f'@plaindo/dav-core/licenses/{path.name}'] = contents
    return notices


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    output = parser.parse_args().output
    notices = notice_files()
    with ZipFile(output, 'w') as archive:
        for name, contents in notices.items():
            archive.writestr(ZipInfo(name), contents)
    with ZipFile(output) as archive:
        if archive.namelist() != list(notices) or any(archive.read(name) != contents for name, contents in notices.items()):
            raise ValueError('Packaged notices do not match their source files.')
    print(f'Verified {len(notices)} notice files in {output.name}.')


if __name__ == '__main__':
    main()
